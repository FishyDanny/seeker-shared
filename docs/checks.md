# Writing a check that cannot pass over nothing

This repository has shipped the same bug five times. It is worth one document.

---

## The shape

Every guardrail here is phrased as an **absence**:

- no unanswered question on the application plan
- no `users.json` in the deploy archive
- no coursework under an EXPERIENCE heading
- no number in the resume that is not in USER.md
- nothing stale

An absence is trivially satisfied by nothing at all. And *nothing at all* is
precisely what a broken upstream step produces — so the check reports success at
exactly the moment it is most needed.

## The five

**The empty apply plan.** A closed SEEK ad yields a plan with zero fields. Every
completeness check over it — "no unresolved questions", "every required field
answered" — is vacuously true. An empty plan and a plan with nothing left to fill
in are indistinguishable, and one of them is ready to submit.

**The empty tar archive.** `scripts/test-deploy-tar.sh` asserted that
`config/users.json` was **not** in the archive listing. On Windows, GNU tar read
`C:/...` as `host:path`, produced nothing, and the assertion held over an empty
listing. The test that proves a failed deploy cannot destroy `profiles/` was
green while testing nothing.

**Partial section coverage.** Adding five correctly-prefixed blocks to a profile
whose twelve older blocks declared no section partially unblocked resume
generation. Fifty-six resumes were written containing coursework and volunteering
with **no EXPERIENCE heading at all**, and `validate.ts` reported zero errors on
every one. Guardrail 8 asks whether a block is under the wrong heading; a block
with no declared section is not under the wrong heading.

**"Nothing stale."** `stale.ts` printed *nothing stale, nothing unaccounted for*
whether it had examined 1200 artefacts or none. A fresh profile, an unreadable
jobs directory, and a mistyped slug all produced the same all-clear. Fixed by
printing the number examined, and by saying so loudly when that number is zero.

**The block-id parser that read a syntax nothing uses.** `blockIds` in
`server/src/sot-append.ts` matched `id: block:...`. Neither profile writes that;
both declare a block with a `### block:<id>` heading, which is what
`pipeline/src/sot.ts` has always parsed. So on live files it found zero ids in
**both** of its arguments, and its two jobs failed in opposite directions at
once: every correctly-written block was refused as having no id, and the
duplicate-id check compared the new ids against an empty set and passed by
having nothing to compare. This one is worth separating from the other four,
because the absence was not produced by a broken upstream step — it was produced
by the check's own parser, which is the case where reading the check is not
enough either. What caught it was running the parser against the real files and
counting the headings independently.

Every one of these was caught by a person reading the check, or by asserting a
count taken some other way. None was caught by running the check alone.

---

## The rules

### 1. An assertion of absence needs an assertion of presence beside it

```bash
# Wrong. True over an empty listing.
grep -q users.json listing && fail

# Right.
[ -s listing ] || fail "the archive is empty"
grep -q users.json listing && fail
```

`test-deploy-tar.sh` now opens with exactly that, and says why.

A parser is the sharpest case of this, because it supplies the absence itself.
Assert its output against a count taken **a different way** — a plain line
count, a grep — over the **real** input, not a fixture. A fixture written by the
same hand as the parser agrees with it by construction, which is exactly how a
parser reading a syntax nothing uses passed its own tests.

### 2. Print the denominator

Every check prints how much it looked at, not only what it found.
`placement.ts` is the model: it reports attributed **and** unattributed entry
lines every run, so a low attribution rate is visible as the check seeing less
than it appears to.

"0 errors" is not a result. "0 errors across 147 documents" is.

### 3. Zero examined is a distinct outcome, and never the good one

Not an error necessarily — a fresh profile really has nothing — but never printed
as a pass. Say *no artefacts examined* and say what would cause it.

This is the same rule `stale.ts` applies to verdicts, where `unknown` never
collapses into `current`, and the same one `storage.ts` applies to reads, where
an unavailable store never answers like an empty one.

### 4. Test the empty case first

When adding a guard, write the empty-input test **before** the happy path. If the
guard passes on empty input, it is not a guard yet.

### 5. Say what a check cannot see

`placement.ts` counts lines it could not attribute to a block rather than
treating them as passing. `readiness.ts` reports a block with no declared section
as a blocker rather than skipping it. A check that silently skips what it cannot
understand reports on a subset and calls it the whole.

---

## Where each of these lives now

| Check | Denominator printed | Zero-examined distinct |
|---|---|---|
| `validate.ts` | yes — documents, letters, variants, errors, warnings | yes, "no evaluations to check" |
| `placement.ts` | yes — attributed and unattributed | yes |
| `stale.ts` | yes, since this document | yes, since this document |
| `readiness.ts` | yes — findings by severity | refuses an undeclared profile outright |
| `test-deploy-tar.sh` | yes — non-empty archive asserted first | yes |
| `storage.smoke.mjs` | asserts the healthy 200 before breaking anything | n/a |
| `drift-report.ts` | yes — files per profile on each side, ledger entries on each side | yes, zero on a side is "missing mount", a missing manifest is "could not compare" (exit 3), never "no drift" |
| `refusal-report.ts` | yes — runs read, distinct questions, unreadable run files | yes, "NO RUNS EXAMINED" |

The last row is the same idea in a test rather than a tool: without a passing
baseline, every failure assertion could be passing because the endpoint was
broken for an unrelated reason.

---

## The check that cannot exist

Every rule above is about a check that reports success over nothing. There is a
second failure, and it is worse, because no check can be written for it at all.

**Every check in this repository runs over output.** `validate.ts` reads a
resume and asks whether its numbers appear in USER.md. `placement.ts` reads a
rendered body and asks whether a block sits under a permitted heading.
`stale.ts` compares an artefact's digests against the file as it stands.
`readiness.ts` reads USER.md and asks whether it has the structure the
generators need.

Not one of them can see what USER.md **never recorded**.

A document written from an incomplete block is not false. Every sentence in it
is true. It is *thinner than the person*, and there is no property of the output
that distinguishes the two. Validate is green, placement is green, stale says
current, and the resume undersells three months of paid work.

### The instance

Until 18 August 2026 the Harbourline Tax block recorded the role and its narrative and
not: the stack, deploying to Railway and AWS, setting up Cloudflare, setting up
Azure AD, integrating AgencyAnalytics, HubSpot, Meta, TikTok and YouTube into
applications, or taking a site from an idea to a finished product through an
agentic design process.

It is the most-cited block in that profile. Every artefact citing it had been
understating the work for months, and it surfaced because Danny happened to
narrate it out loud while preparing for an interview.

### What can be built, and the one thing that must not be

`block-mirror.ts` and the panel on `#/setup` are the answer, and their design is
constrained by guardrail 1 rather than by taste:

- **It compares a block against the person's own other blocks**, never against a
  template. A fixed list of facets — stack, tools, deployment, scale, outcome —
  is a claim about what somebody's career ought to look like, and it is wrong
  immediately: the two profiles here do not share a vocabulary. One writes
  `Stack:` and `Metrics (VERIFIED):`; the other writes `Delivered work
  (VERIFIED):`, `Provenance:` and `Limits:`.
- **It reports how many documents already rest on each block.** An omission on a
  block 712 artefacts cite has cost 712 times what the same omission costs on
  one nothing cites, and that number is the whole argument for looking.
- **It links to the sentences that were actually made from a block**, through
  the block filter on `#/` search. Reading those together is where a person
  notices their own omission — it is what happened the one time this was caught.
- **Nothing suggests a fact.** There is no "did you also do X?" to click yes on,
  and none may be added. That inverts guardrail 1: the file is the source, and a
  suggestion is a claim looking for a yes. A person who accepts one has not
  recorded something they did; they have agreed to something a machine proposed
  about their own life, which is the failure mode this whole system is built to
  make impossible.

**This gap is permanent.** Nothing can know what somebody did and did not write
down. The mirror does not close it and does not claim to — it puts the absence
where a person will meet it, and the person is still the only one who can say.
