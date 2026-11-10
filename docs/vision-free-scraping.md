# Reading job ads without looking at them

Seeker's intake has never used a model to read a page, and `pipeline/src/scrape.ts`
has said why since the first commit: *browser automation driven by a language model
is slow, costs tokens per page, and fails in ways that are hard to reproduce. A
model never needs to read a job board; it needs the text off one.*

That was three hand-written Playwright scrapers. This document is about what
replaced the guesswork underneath them — a tiered extractor in
`pipeline/src/extract/` that can be pointed at a source nobody has written a
scraper for — and, more usefully, what each site actually publishes. Most of the
cost of adding a source is finding that out, and it is not discoverable from the
rendered page.

## The tiers

Ordered by how much of the extraction the publisher has already done, which turns
out to be the same as ordering them by how long they survive a redesign.

| Tier | Source | Browser | Stability |
|---|---|---|---|
| `ats-api` | the applicant tracking system's public board JSON | no | vendor-versioned interface |
| `json-ld` | `schema.org/JobPosting` embedded in the page | no | contract with Google for Jobs |
| `dom` | text read out of the rendered page | yes | breaks on any redesign |

Tier 1 is not a scrape. An ATS publishes its customers' open roles as JSON so
aggregators can index them, so it is a supported interface: one request returns a
whole board, already structured. Tier 2 is markup employers emit so Google will
index them, which is why it outlives CSS selectors — it is a contract with a search
engine rather than an implementation detail.

## What each site actually publishes

Established by probing, not by assumption. This is the table worth keeping,
because every entry in it cost a request to learn and none of it is visible from
looking at the page.

| Site | JSON-LD `JobPosting` | Client-side JSON | What is used |
|---|---|---|---|
| SEEK job page | no — a `WebSite` node only | no; the body is server-rendered | `dom` |
| Jora job page | none at all | no | `dom` |
| Workforce Australia | none at all | **yes — a public REST API** | that API |
| Greenhouse-hosted page | no — `WebPage` only | — | the Greenhouse board API |
| Ashby-hosted page | **yes, rich** | — | the Ashby board API |
| Lever-hosted page | **yes, rich** | — | the Lever board API |
| Getro-hosted VC board (Blackbird, Airtree) | no | **yes** — `__NEXT_DATA__` on each job page | the job page's link, then the employer's ATS API |
| CareerOne search page | no | yes — ~300-character snippets and an `apply_url` | nothing (see below) |
| BuiltIn job page | no | no; the apply link is empty until signed in | nothing (see below) |

Two findings did the most work here.

**SEEK and Jora cannot be made selector-free.** Neither emits `JobPosting`
markup. SEEK server-renders the ad body into the HTML — its GraphQL calls carry
only badges, recommendations and feature flags, and `window.SEEK_APOLLO_DATA`
holds nothing but flag evaluations. So the DOM is the only source for both, and
the useful question is not how to avoid it but how to fail when a selector stops
matching. SEEK's `data-automation` attributes are its own test hooks rather than
styling classes, which makes them the most stable handle the page offers.

**Workforce Australia has a public REST API.** The board is an Angular app, so
`curl` returns an empty shell and Playwright looked like the only thing that could
see the listings. That was true of the HTML and false of the site: the client is
fed by plain JSON on the same origin.

```
/api/v1/global/vacancies/?occupationCodes=<code>&pageNumber=1&pageSize=100
/api/v1/global/vacancies/<vacancyId>
```

## What the Workforce rewrite bought

The step used to launch a browser and fetch a detail page per ad, because the
search cards carry no employer name. All of that goes away.

- **No browser**, so the step no longer depends on a working Playwright install.
- **No detail page per ad.** The search response carries the full description and
  the employer name, so the old "every ad needs its detail page fetched before it
  can even be named" no longer holds. One request per new ad remains, for
  `applicationQuestions`, which is the only field the search response omits and
  is worth having — it states the employer's gate in their own words before any
  scoring effort is spent.
- **The link-out flag became structural.** `docs/browser-automation.md` records
  that 77 of 126 ads were link-outs and that "missing employer name ⇔ link-out"
  held for all 126. The API states it outright as `isExternalJob`. On a sample of
  50 the two agreed exactly — 3 external, all three with no employer name. The
  same rule, read rather than deduced.

### Checked against the corpus

Every one of the 49 Workforce ads the previous DOM scraper had written was
re-extracted through the API and compared.

**49 of 49 ids identical**, so nothing is re-filed, re-scored or applied to twice.
Bodies: 16 byte-identical, 28 differing only in bullet markers and line breaks, 5
differing further. Every one of the 33 differences is the API carrying something
`innerText` had lost — none is the API losing something:

- **Line joins.** The DOM version glued a heading onto the end of the previous
  sentence: *"...and SOAR tools. Permanent Residents (PR) and Australian Citizens
  are eligible to apply"*. The API keeps them separate.
- **Bullet and numbered-list markers.** Dropped by the render, preserved by the
  API — which matters, because the scoring step reads one bullet as one
  requirement.
- **Page chrome.** One ad's DOM body contained `www.infosys.comarrow_outward`
  and *"Opens in new window or tab"* — a Material icon ligature and a
  screen-reader label from the link, read as if they were ad text. The API body
  has the clean sentence.

Two normalisations were needed to get there, and both came out of this comparison
rather than out of design:

- One employer writes in markdown, so the API returns `## Position Overview` where
  the page rendered `Position Overview`. The step strips ATX heading markers, and
  only when followed by whitespace, because another ad in the same corpus opens
  with the hashtag `#Inadactin`.
- One ad's description is **doubly** entity-escaped: the employer pasted `&nbsp;`
  runs into the editor and storage escaped them again. A single decode left 1440
  characters of visible `&nbsp;` inside the ad body, which the scoring step would
  have read as part of the requirements. `toText` therefore decodes to a fixed
  point (bounded at three passes) instead of once — which is also what unwraps
  Greenhouse's single layer of escaping. After the fix, none of the 49 bodies
  contains a surviving tag or entity.

## Employer boards

The three boards are aggregators. A role advertised only on the employer's own
careers page never reached this pipeline at all, and those are often the ones
worth having — the applicant pool is whoever thought to look.

`pipeline/src/employers.ts` closes that without a scraper per employer. Four ATS
vendors are supported, each written against a live payload:

| Provider | Endpoint | Notes |
|---|---|---|
| Greenhouse | `boards-api.greenhouse.io/v1/boards/<slug>/jobs?content=true` | `content` is entity-escaped HTML — decode before stripping tags |
| Lever | `api.lever.co/v0/postings/<slug>?mode=json` | ad split across four fields; `lists` holds the qualifications |
| Ashby | `api.ashbyhq.com/posting-api/job-board/<slug>` | `isListed: false` means unpublished, skip |
| — | — | a `*Plain` field is a *rendering*, not a guarantee — see below |
| SmartRecruiters | `api.smartrecruiters.com/v1/companies/<slug>/postings` | list carries no description; one fetch per posting |

Every description goes through `toText` regardless of which field it came from,
including the ones the vendor calls plain. Lever's `descriptionPlain` is its
rendering of the rich-text field rather than a promise about the contents, and on
the boards checked it carried a raw `<img ...>` an employer had pasted into the
editor. Across 842 postings from all four providers, no body now contains a
surviving tag or entity.

SmartRecruiters is the reason the step title-filters *before* hydrating: an
employer's board is their whole company, and a 400-role board would otherwise be
400 requests to read the handful in scope. The filter is the profile's own
`titleAllowlist`, so this cannot narrow a search in a way the operator has not
already configured.

Workable and Recruitee were probed and left out, for different reasons. Workable's
widget endpoint answered 200 for ten slugs and returned zero jobs for every one of
them, so it never showed a populated `jobs` entry to write a mapping against — and
a 200-with-nothing is useless as an "is this company here?" signal too. Recruitee
never answered at all: every slug tried 404'd, so no shape was seen. In both cases
there was no response to write against, and an adapter written against an imagined
schema fails the same silent way a wrong slug does.

## Finding a board, and why it is not automatic

The step needs a `(provider, slug)` pair, and the tempting way to get one is to
lowercase the company name and try it against each vendor. That is the move the
contact rules forbid, and it fails identically: a guessed slug that 404s is
indistinguishable from an employer with nothing open, so a wrong guess reports "no
roles" forever and nobody notices. Five of the seven slugs guessed while building
this returned 404.

`npm run employers -- --discover <domain>` therefore reports two kinds of result
and never merges them:

- **LINKED** — the slug was read out of a url the employer publishes on their own
  careers page, and the board then answered with roles. Quoted, then confirmed.
- **GUESS** — the slug was constructed from the domain and some board answered to
  it. This stays a guess even when it returns 600 roles: a board answering proves
  a board of that name exists, not that it belongs to this employer. The board's
  own name for itself is printed so a namesake is visible.

Only the operator promotes a guess. `--discover` prints entries to paste and never
writes `profiles/<slug>/employers.json`, because that file is authored input like
`resume-variants/`, and a pipeline step that edits authored input is exactly how a
guess quietly becomes a fact.

The guess pass exists because link-scraping alone misses real boards: Canva's
careers site is client-rendered, so the SmartRecruiters link is not in the HTML
that a fetch returns, and the domain guess finds it immediately.

## Venture funds' portfolio boards (step 1g)

Added 1 October 2026. `pipeline/src/vc-boards.ts`, parsers in
`pipeline/src/extract/getro.ts`.

Blackbird (`jobs.blackbird.vc`, 1,079 roles) and Airtree (`jobs.airtree.vc`,
1,745) publish every open role across their portfolios, on boards hosted by
Getro. Most of those companies are Australian startups that advertise on their
own ATS and nowhere else. Of Blackbird's 291 Australian roles on the day this was
measured, **245 linked straight to a posting on Greenhouse (75), Ashby (104),
SmartRecruiters (51) or Lever (15)** — boards `ats.ts` already reads. The rest
went to Employment Hero (9), Workable apply pages (7), LinkedIn (6), HiBob,
Breezy, JazzHR and companies' own sites.

So the board is used as a list of links and nothing else:

```
sitemap.xml       -> every job page on the board          (one request)
listing?filter=   -> the newest 20 in Australia            (one request)
title allowlist   -> which pages are worth reading
job page          -> the link to the employer's posting    (one request per new role)
ATS board API     -> the ad, for the posting id in the link (one request per employer)
```

**The body is never the board's.** A Getro job record carries its own copy of the
description; it is the fund's copy, refreshed on the fund's schedule, and writing
a RawAd from it would be writing one from a mention. The ad is whatever the
employer's ATS lists under the id in the link, matched **on the id and never on
the title** — one board holding two "Software Engineer" roles is ordinary. A link
the ATS no longer lists is dropped and named. The RawAd is built exactly as step
1d builds one (`source: "employer"`, the same `buildAdId`), using the company
name from `employers.json` when that board is already configured, so a role
reached both ways gets one id.

**Which pages, and why only those.** Getro's search API at `api.getro.com` would
be one request per page of results, and its robots.txt is `Disallow: /` for every
agent — the category LinkedIn's guest endpoint was excluded under. It is not
used. The board hosts say `Allow: /` and `Crawl-delay: 1`, and publish a sitemap
(272 of the 291 Australian roles were in it; the newest are the ones missing, so
the filtered listing supplies them). The step reads robots.txt first and refuses
a board whose rules disallow the pages it would read, or whose rules it cannot
read at all.

**Cost.** The sitemap carries no location, and roughly nine in ten in-scope
titles on these boards are overseas, so the first run reads a lot of pages to
find the Australian ones. `sync/vc-board-links.json` remembers what each page
said — shared by every profile, because a board's page does not depend on who is
asking, and held back by `sync-pi.mjs` as host-local — so later nights read only
new roles. `--max-pages` caps a run (200 nightly, 40 from the dashboard button,
60 from the desktop app) and the count left over is printed.

## UNSW Connect (step 1h)

`unswconnect.unsw.edu.au` is UNSW's careers portal, run on GradConnection's
campus platform (every listing carries `author: "Gradconnection"`). Measured
on 12 October 2026:

- **robots.txt** allows `/` and disallows `/admin/` and `/api/`. The client
  loads more listings from `/api/campaigns/`, so that is not used.
- **`/careers` is server-rendered and needs no sign-in.** The page embeds the
  store it rendered from as `window.__CAMPUS_STATE__`, a JavaScript literal
  (bare `undefined` included) of about 4 MB per 100 listings. Each listing has
  its full body, title, employer, locations, closing date, graduation window,
  work rights, job type and where to apply.
- **The page honours `limit` and `offset` server-side.** The default render
  holds 6; `limit=100` returned 100, `offset=100` the next 100.
- **Danny's nineteen disciplines in New South Wales:** 214 listings in three
  page loads. Bodies were 485 to 18,512 characters of HTML, median 3,729; one
  listing in 214 was under 500. None had closed. Job types: 100 graduate, 76
  internship, 16 casual, 8 part-time student, 7 entry-level, 3 volunteer, 2
  cadetship, 1 alumni, 1 learnership.
- **Where Apply goes:** 181 to a link and 33 to an email address. By host:
  TikTok 43, EY 27, Citadel Securities 18, then a long tail. One goes to SEEK.
- **Overlap:** 89 of the 211 written share an employer and title with another
  ad, mostly Jora copies of GradConnection's own board. A copy of dedupe's rule
  (without its identical-body bucket, so a floor) groups 83 of them.
- **Eligibility:** every listing states a graduation window. 132 of 214 exclude
  somebody who finished the year before, including 71 of the 76 internships and
  44 of the 100 graduate jobs. The window and work rights are appended to the
  body for the scorer; nothing filters on them.
- **The listing page's Apply button goes to the portal's sign-in**
  (`/login?redirect=campaign/...`) when signed out. The employer's link is in
  the store, so the raw ad records it as `apply_url`.

Nothing here applies. Scored roles above the threshold reach the hand-over list,
linked to the employer's form or the email address.

## Employment Hero (step 1i)

Measured 13 October 2026. `jobs.employmenthero.com/search` redirects to
`employmenthero.com/jobs/search/`, a WordPress page whose results come from
`/wp-json/eh-api/v1` -- disallowed by robots.txt, which also sets
`Crawl-delay: 10`. The `wp-sitemap-positions-N.xml` sitemaps list 17,623
`/jobs/position/<slug>/` pages, each with a schema.org JobPosting (a Perth chef
role parsed to a 4,560-character body with salary and employment type).

Sampled across the list: removed (404), no posting, and postings dated July
2022, January 2025, May 2026 and July 2026, in no order a reader could exploit.
A first live dry run of 8 in-scope pages found 5 removed and 3 stale. So the
step reads a capped number of pages a night and caches every answer; expect a
few roles a night, not hundreds.

The first live run on the Pi (60 pages, software, data, actuarial and insurance
tracks) found 29 removed and 31 postings, every one dated 35 days earlier --
one batch, just past the original 30-day cutoff. A removed job answers "Job Not
Found", so a page that still serves a posting is a fair sign it is open; the
default is now 60 days, and a cached posting turned away under old settings is
read again once the settings would keep it.

## UNSW's employability job list (step 1j)

Measured 3 November 2026. `www.unsw.edu.au/employability/resources/job-opportunities`
is a different list from UNSW Connect: employers' opportunities sent to the
university, loaded by the page from a CSV it names in `data-api-url`
(`/content/dam/pdfs/employability/jobs-listing/2026-10-job-opportunities-degree-choices-v3.csv`,
so the month is in the name). robots.txt allows both and sets `Crawl-delay: 10`
for every agent. Node's fetch is served both plainly.

- **The CSV is a list of mentions.** Columns: Employer, Role, Closing Date
  (d/m/yyyy), Opportunity link, and four that repeat them. No body, no
  location. 104 rows; 83 open and in scope for one of danny's tracks.
- **Where the links go**, for those 83: 6 to an ATS an adapter reads (Flow
  Traders on Greenhouse, four PwC Workday postings in Singapore), 1 to a page
  with a JobPosting (Dandy, remote), 33 to pages with none (careers indexes,
  Dayforce and Personio job pages, application forms, Notion), 39 that would
  not load (30 PwC Hong Kong short links on mokahr.com that redirect past the
  four-hop limit, 404s, 403s), and 3 to SEEK or LinkedIn. About half the rows
  are Hong Kong, Singapore or China roles.
- **So the step writes only what the employer publishes as structured data**
  and names every other row with its link and reason, for him to paste on the
  launchpad. A DOM read was ruled out: a careers index (Jane Street's open-roles
  page, a company's `/careers`) would be written as one ad, and with no location
  in the row it could not be held to the location filter. The first dry run
  wrote none of the 83.

## Prosple, measured and left alone (3 November 2026)

`au.prosple.com` (formerly GradAustralia) lists graduate programmes,
internships and entry-level roles: 173, 152 and 379 on its Sydney pages that
day. robots.txt allows the listing pages (`/<field>-graduate-jobs-programs-in-sydney-australia`,
paged with `?start=N`) and the job pages, which carry a JobPosting and an
opportunity record (`expired`, `applicationsOpen`, `applyByUrl`) in
`__NEXT_DATA__`. The sitemap lists 29,860 job pages, generated a month earlier,
and 13 of 15 sampled had closed. The terms license the content "for Your
personal purposes".

**It is not read, because its bot check is aimed at this reader.** The search
page and prosple.com sit behind Cloudflare's "Just a moment..." check. A plain
`curl` was served the listing and job pages, which is how the above was
measured; Node's fetch, the client every step here uses, was answered 403 with
`cf-mitigated: challenge` on the listing pages, the job pages and the sitemap,
and was served only robots.txt. Reading the pages through a client the check
happens not to flag would be getting past a check meant for exactly this
reader, so that is not done, and nor is a browser that solves the challenge.
A reader was written and tested and is parked on the branch
`hold/prosple-reader-2026-11-03`, unmerged; it stops by name on the check.

What reaches Seeker from Prosple anyway: Jora syndicates some of its ads, filed
under the employer "Gradaustralia" rather than the real one. A Prosple role he
wants is pasted as text on the launchpad; the link form would meet the same
check and say to paste the text.

## Boards deliberately not added

CareerOne was measured on 1 October 2026 and adds almost nothing. Its search
pages server-render each listing's `job_description` cut to about 300 characters
and ellipsised — a mention — and the full ad lives under `/jobview/`, which its
robots.txt disallows for every agent. Across five searches (software engineer,
graduate software engineer, data analyst, graduate, marketing coordinator), 8 of
100 listings carried an `apply_url` off CareerOne at all, and all eight were
government portals (SA Child Protection, QLD Smart Jobs, NT Government) rather
than an ATS this pipeline reads. Everything else applies on CareerOne itself.

BuiltIn (builtin.com) is a US board. Its job pages carry no `JobPosting`
markup, the employer's apply link is an empty string until somebody signs in,
and robots.txt disallows the search URLs (`/jobs*?search=`). A remote search
filtered to Australia returned a handful of US-headquartered roles.


Indeed and LinkedIn were considered and left out. Indeed's public job-search API
was withdrawn, and both actively block scripted access and prohibit it in their
terms. That sits badly against the posture already written into `scrape.ts`: low
volume, a single operator's personal job search, and the operator responsible for
lawful use. Jora already aggregates a large share of the same inventory, and step
1d reaches the employer directly, which is better than either.

Glassdoor was assessed on 17 August 2026 and is a hard block. The link its own
alert emails use — `www.glassdoor.com/partner/jobListing.htm` — answers 403 and
redirects to a page titled "Security | Glassdoor" with no JSON-LD on it, and
`robots.txt` disallows `/partner/`, `/partners/jobs/` and `/jobview/`. Those are
the exact paths, so there is nothing here to be clever about.

LinkedIn is technically reachable and still excluded. `/jobs/view/<id>` returns
200 with the full ad, and robots.txt permits that one path. But the two routes
that are actually convenient are both disallowed — `/jobs-guest/` (the
undocumented guest endpoint) and `/comm/` (the form every alert email uses) —
and the User Agreement prohibits automated access regardless of what robots says.
The account exposed is the operator's own, which is where recruiters find them.

## What stands in front of submit, measured

Recorded because "can Seeker apply there?" is asked of every board, and the
answer is a measurement rather than an opinion. On 1 October 2026 each apply page
was loaded in a headless browser, read and not submitted, and the requests it
made were recorded:

| Where | What the apply page loads |
|---|---|
| Greenhouse (`job-boards.greenhouse.io`) | reCAPTCHA **Enterprise** |
| Ashby (`jobs.ashbyhq.com/.../application`) | reCAPTCHA |
| Lever (`jobs.lever.co/.../apply`) | hCaptcha |
| Workable (`apply.workable.com/.../apply/`) | Cloudflare Turnstile |
| SmartRecruiters (the "I'm interested" one-click flow) | DataDome (`captcha-delivery.com`) |
| JazzHR (`applytojob.com`) | reCAPTCHA |
| Employment Hero | a sign-in wall, then reCAPTCHA |
| Workforce Australia | reCAPTCHA, already on the search page |
| Breezy | nothing on page load; required fields are motivation essays |

Every vendor with meaningful volume puts a captcha between a form and its submit
button, so CLAUDE.md's "no ATS submitter" rule stands and now rests on seven
vendors rather than two. Two things were **not** observed on this run and are
stated as prior knowledge: Workday's per-employer account (the Apply click in a
headless browser did not leave the job page), and Workforce Australia's apply
flow, which needs a signed-in jobseeker account. Breezy is not worth an
exception: it carried 2 of Blackbird's 291 Australian roles, and its required
questions are the kind CLAUDE.md holds back from any automated answer.

## robots.txt on the hosts these adapters call, measured 1 October 2026

| Host | Used by | robots.txt for `*` |
|---|---|---|
| `boards-api.greenhouse.io` | step 1d/1g, Greenhouse plans | `Disallow: /embed/` only |
| `api.lever.co` | step 1d/1g | `Allow: /` |
| `api.ashbyhq.com` | step 1d/1g | no file (answers 401) |
| `jobs.ashbyhq.com` | Ashby apply pages | `Disallow: /api/` -- the endpoint the apply page loads its form from |
| `<tenant>.wdN.myworkdayjobs.com` | step 1d, Workday | `Disallow: /refreshFacet/` only (CBA's tenant) |
| `api.smartrecruiters.com` | step 1d/1g, SmartRecruiters | `Disallow: /` (only LinkedInBot is allowed `/v1/companies/`) |
| `www.workforceaustralia.gov.au` | step 1c | `Disallow: /` (Googlebot, bingbot and a few named crawlers allowed) |
| `api.getro.com` | not used | `Disallow: /` |

Two of the hosts in use say `Disallow: /` to an unnamed agent. They are not the
same case as Getro's, and the difference is recorded rather than decided here:
SmartRecruiters documents its Posting API as public, for career sites and job
boards to read, while Workforce Australia's `/api/v1/global/vacancies` is the
undocumented JSON its own Angular client calls -- closer to Getro's API, which
was excluded on exactly this evidence. Whether either stays is the operator's
call.

## Adzuna is a mention feed, not a board

Adzuna was added on 18 August 2026 and is the one aggregator here with a
documented API and no terms problem: the operator holds their own key.

It does not produce ads, and the reason is a measurement rather than a policy.
Across every result of an 880-role Sydney query, `description` came back at
exactly 500 characters, ellipsised. It is a search-results snippet.

That is why `adzuna.ts` sits beside `alert-digests.ts` rather than in `extract/`.
Writing a `RawAd` from a 500-character snippet is the worst failure available in
this pipeline, because nothing downstream would catch it: it would satisfy the
schema, pass `validate.ts`, get scored, and produce a tailored resume and a cover
letter — every one of them a judgement about a paragraph of truncated marketing
copy rather than about the role. An empty body is visibly nothing; a wrong body
is not. `redirect_url` is not the way around it either: that is Adzuna's own
site, and reading it is the scrape the API exists to make unnecessary.

What Adzuna supplies is the employer's *name*, which step 1e bridges to their own
board. See `docs/alert-bridge.md`.

## Restraint carries over

Everything here goes through `pipeline/src/extract/http.ts` so the pacing is one
decision rather than one per adapter: the same `SCRAPE_DELAY_MS` the board
scrapers use, one retry rather than a backoff ladder, and a timeout. A board that
is down tonight is scraped tomorrow. This matters more for step 1d than for the
aggregators — a careers page belongs to a much smaller operator than SEEK does.
