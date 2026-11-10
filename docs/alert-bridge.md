# The alert bridge (step 1e)

`npm run alerts -- --profile <slug> --since <yyyy-mm-dd>`

Indeed, LinkedIn, Glassdoor, Getro and SAP's jobs2web all mail the operator roles
this pipeline never sees. They are personalised, they are filed under
classifications the search config does not sweep, and — unlike SEEK and Jora —
none of those boards can be read directly. `docs/vision-free-scraping.md` records
what each one answers and why it is left alone.

Reading the mail they addressed to the operator is a different act from reading
their site, and it is the only one of the two this repository does.

Adzuna is the same shape arriving by a different route: a documented API the
operator holds a key for, queried on demand rather than waited for.

## A mention is not an ad

Everything this step collects is a **mention** — a company, a title, a location,
and no body:

| Source | Carries | Body |
|---|---|---|
| Indeed | title, company, location, ~150-char blurb | no |
| LinkedIn | title, company, location | no |
| Glassdoor | company, title, location; also the employer's star rating and the listing's pay, which step 9e records for the role page and this step does not use | no |
| Getro | title, company, location | no |
| jobs2web | title, **and a link on the employer's own host** | no |
| Adzuna | title, company, location, 500-char snippet | no |

So the bridge **ingests nothing**. It names employers worth reaching through
their own board, and `employers.ts` then reads that board properly — which yields
a real ad body, a real closing date, and `apply_mode: "on-platform"`.

The temptation is to write a `RawAd` from the snippet, and it is the worst
failure available here because nothing downstream would catch it. A 500-character
snippet satisfies `schema/job.schema.json`, passes `validate.ts`, gets a
`fitness_score`, and produces a tailored resume and a cover letter — every one of
them a judgement about a paragraph of marketing copy rather than about the role.
An empty body is visibly nothing. A wrong body is not.

## The chain is only as good as its first link

This is the whole design, and the thing to re-read before changing anything here.

`detectAts(domain)` is trustworthy **because the operator supplies the domain**.
Hand it a domain constructed from a company name and the chain reads:

> guess → somebody's real careers page → their real ATS link → a board that
> answers with 200 roles

Every step after the first is solid evidence about the wrong company. The result
is a guess laundered into a finding, and it is worse than a 404, because a 404 is
obviously nothing and this is obviously something.

So a constructed domain **caps the whole chain**, however convincingly a board
answers. The tiers, and what each one rests on:

| Tier | Rests on | Safe to ingest from |
|---|---|---|
| `configured` | the operator already pasted it into `employers.json` | yes |
| `employer-link` | a host the employer published in mail they sent | yes |
| `constructed` | a slug built from the company name; a board answered to it | **no** |
| `unresolved` | nothing found, or an ATS this pipeline cannot read | n/a |

`constructed` is the same tier as a `pattern` contact address and a guessed ATS
slug, and it is not promoted for the same reason: a board answering proves a
board of that name exists, not that it is this employer's. Two companies share a
name often enough that it has to be eyeballed, which is why the board's own
reported name is printed next to every guess — that is the one-second check.

**Only the operator closes that gap.** Nothing here infers it from a confidence
score, a role count, or the slug looking tidy.

Because the guess is cheap and obviously a guess, it probes the ATS boards
directly by slug rather than walking a guessed domain's website. Fetching the
careers page would cost six requests to produce a *better-looking* answer that is
exactly as unfounded, and looking better is precisely the failure mode.

## Nothing is written

`profiles/<slug>/employers.json` is authored input, like `resume-variants/`. A
pipeline step that edits authored input is how a guess quietly becomes a fact, so
this prints entries to paste — the same contract `employers --discover` has, for
the same reason.

The full path, and it deliberately does not complete in one run:

```
alerts  ->  operator confirms  ->  employers.json  ->  employers  ->  prefilter  ->  score
```

## Two numbers on every run

Each source reports **mentions parsed** and **entries unparsed**. Both, always.

A parser that has stopped matching reads exactly like a sender who has stopped
mailing, and only the second number tells them apart. This is the same reasoning
`placement.ts` prints its attribution rate for: a check that is seeing less than
it appears to is worse than one that is visibly broken.

The same rule governs the probe cap. A company past `--limit` is listed by name
rather than folded into a count, because "not checked" and "checked and found
nothing" mean opposite things and look identical in a total.

## Parsers are written against real payloads

Every parser was written against a message in the operator's mailbox, with the
field positions those messages actually used — the rule `extract/ats.ts` holds
for the same reason. A parser written against an imagined layout returns nothing,
and nothing is indistinguishable from a quiet week of job alerts.

Two that are worth knowing about, because both were wrong on the first attempt:

- **Indeed** anchors on the *location*, not on the first hyphen. `Emirates -
  Australia` and `Direct Entry Captain - Pilot` are both `X - Y`; only the first
  is a company and a place. Anchoring on the hyphen reads that role as a company
  called "Direct Entry Captain".
- **Glassdoor** reads the company from a `<span>` and the title and location from
  the first two `<p>` elements *inside the listing anchor*. Flattening the anchor
  to text destroys the boundary: `Avreo Software Engineer (AI / Full Stack)` has
  no separator in it once the tags are gone, and there is no way to tell where
  the company ends. The class names are hashed and regenerated on every send, so
  none of them are matched on.
