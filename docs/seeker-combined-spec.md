# Seeker: the combined spec of open work

**Status:** draft for Danny. Written 9 November 2026 from every spec, plan and report in the
project. It lists what is still open, ranked by money, and says what each item has to connect
to. Nothing here is built by being listed, and nothing here changes a rule in `CLAUDE.md`.

**Payoff:** a paid job. Every item says whether it serves money (more or better applications,
more interviews turned into offers), evidence for the search, or hours saved. Items that serve
none, given that Danny is the only person using this install, are listed under Dropped.

**Rules:** `CLAUDE.md` governs every item, and this file does not restate it. Where an item
touches a rule, it names the rule. An item that conflicts with one is under Dropped, with the
rule named.

**Checked against the evidence (9 November 2026):** a research report (private, not part of
this repository) grades every workstream against Seeker's own outcomes and outside research. Its finding, which
reorders this spec: W1 to W11 mostly repair leaks. The variables that actually separate Danny's
outcomes are who sends (12.5 interviews per 100 by hand against 3.4 by the autopilot since
1 October; all four in-field interviews were hand-sent), the role's level, and how fresh the ad
is. The fit score predicts no reply at all. Workstreams W12 to W17 and the weekly workflows in
section 4a were added for that reason. The hand-sent advantage rests on 24 applications and
three interviews, so the weekly counts in J1 are the test that confirms or overturns it.

**Danny's decisions (9 November 2026):**

- Build, in this order: W1, W13, W12, W3, W15 with W5, W14, W18. Each piece is tested, landed on
  main and deployed to the Pi before the next starts.
- W17: the autopilot stays as it is, in-field roles included.
- W18: Seeker only drafts, both emails and LinkedIn messages. Danny sends every one himself.
  Contacts printed in SEEK ads are still read. Speculative letters go only to addresses an
  employer published on its own site.
- W2, international remote, waits until the pieces above are built.

**New preference (9 November 2026):** international remote roles are acceptable, as well as
roles in Sydney. That is workstream 2. It is a search preference only. It says nothing about
what Danny can legally or practically do for an overseas employer, which is decided per role
from the ad and his record.

## 1. Where this came from

| Document | What it is now | Open items found |
|---|---|---|
| `docs/seeker-mega-spec.md` (6 Nov) | Superseded by this file. Its rules section is a restatement of CLAUDE.md. | About half of its 38 features are built; the rest are folded in below or dropped |
| `docs/feature-roadmap-spec.md`, `comprehensive-feature-spec.md`, `additional-gaps-analysis.md` | Historical. Their unsupported figures are withdrawn (section 8). | About ten items the mega spec missed, two of them already built |
| `docs/mockup-seeker-interactive.html` | Historical. Every figure in it is a placeholder. | One: a "watch listing" button (dropped) |
| `docs/research/global-job-platforms-2026/` | Research record, kept. | A user-study gate (section 7) |
| `docs/plans/2026-09-23-improvement-plan.md`, `2026-09-24-master-plan.md`, `2026-09-24-ux-review/` | Historical. About 70 of 112 items built. | Folded into workstreams 5, 6, 9, 10 and 11 |
| `docs/plans/2026-10-*` (special requests, To do, unattended review, mail labels) | Built, apart from the items below. | Workstreams 3 and 10, and Danny's list |
| `docs/superpowers/specs/2026-10-18-smarter-applications-design.md` and its plan, `docs/smarter-applications.md` | Built and deployed 22 October. | Seven parked fixes (workstream 10) and Danny's deploy items |
| `docs/superpowers/specs/2026-10-23-claude-cli-*` | Built. | One guard (workstream 10) |
| `docs/superpowers/specs/2026-10-30-waiting-for-your-answer-design.md` | Approved by Danny on 30 October, **not built**. | Workstream 3 |
| A private infrastructure design for the Pi (not part of this repository) | Stages 0 and 1 partly live. | Workstream 9 |
| Private reports under `sync/<slug>/reports/` (not part of this repository) | Reports, kept. | Workstreams 4, 6, 7 and 11, and Danny's list |
| `docs/auto-apply.md`, `docs/desktop.md` ("not built" sections) | Current docs. | Workstream 7, and three desktop items dropped |

## 2. Already built, so not to be built again

| Proposed as | What does it |
|---|---|
| Score breakdown, keyword gaps (mega S1, S2) | `score_breakdown`, `ad_keywords_matched` and `ad_keywords_missing` in `schema/job.schema.json` |
| Eligibility (D2) | `restricted.ts` (student-only roles), the standing facts the scorer is shown, `distance.ts`, `pay.ts` |
| Reposts, alert intake, pasted ads (D4, D5) | `dedupe.ts`, `carry-reposts.ts`, `alerts.ts`, `ingest-email.ts`, `ingest-url.ts --pasted` |
| Prioritising new roles | `maxDaysSinceFirstSeen` (off on the Pi), newest first within field rank in the autopilot |
| Closing-soon flag | `DeadlineBadge.tsx`, the `closes:` filter, the evening email |
| Assisted autofill, browser clipper (D6) | `apply/prefill.ts` (Greenhouse, Lever) and `apply/live-fill.ts` (Ashby, Workable) in the desktop app |
| Profile import (A1) | `draft-blocks.ts`, `sot-append.ts`, `triage.ts`, `intake.ts` |
| Form coverage (A3) | the apply plans and the hand-over list |
| Interview prep (I1) | `prep-docs.ts` and the story bank. `InterviewMode.tsx` is a 31-line panel from an earlier profile and is not where prep lives. |
| Reminders and digests (C2) | `reminders.ts` and the 6pm evening email |
| Contacts, network, follow-ups (R1, R2, R3) | `contacts.ts` with Hunter, `network.ts`, `followups.ts` |
| Employer research (T2) | `research/employer-facts.ts`, research notes, `employer-ratings.ts` |
| Timeline, status proposals, funnel (T3, T4) | stages, To do, mailbox signals, `analytics.ts` (reports its denominators), `outcomes.ts` |
| Bulk status, phone layout (T5) | `JobTable.tsx` bulk status change, cards below 1024px |
| Rejection reasons (L1, part) | SEEK's screening feedback in `email-scan.ts`, `outcome-lessons.ts`, `channel-report.ts` |
| Employer cooldown (instead of a "slow responder" warning) | `employerCooldownDays` |

## 3. Workstreams, ranked by money

Each has: what it is, the payoff, what it connects to, and how to know it worked.

### W1. Stop answering other countries' work-rights questions with Australia's (do first)

**Found 9 November 2026.** `apply/match.ts` sends every "authorised to work", "citizen or
permanent resident" and "sponsorship" question to the `work_rights` answer, and its entailments
answer from the words "citizen" and "no sponsorship" with no country check. Run against a recorded
line of "Australian citizen. No sponsorship required.", it answers:

| Question | Answer it types |
|---|---|
| Are you legally authorised to work in the United States? | Yes |
| Are you authorised to work in the UK? | Yes |
| Will you now or in the future require sponsorship in the US? | No |
| Are you a US citizen or permanent resident? | Yes |
| Do you have the right to work in the European Union? | Yes |

Each of those is a false statement to an employer. Today the boards are pinned to Sydney, so
such forms rarely arrive. Live-fill (Ashby, Workable) uses the same matcher, and SEEK carries
some overseas employers' ads. W2 would make it common.

- **Change:** a work-rights, citizenship or sponsorship question that names a country or region
  other than Australia stays unanswered, unless USER.md has a line labelled for that country. A
  question naming no country is held when the role's location is outside Australia. This only
  holds more, so it is the safe direction under step 7's rules.
- **Connects to:** `apply/match.ts` (the rule and the entailments), the place-name list in W2,
  and `pipeline/test/` with each row above as a case. The live-fill reader gets it for free.
- **Done when:** every row above stays unanswered in a test, and an Australian question
  ("Do you have the right to work in Australia?") is still answered Yes.
- **Payoff:** money, by not losing roles to false answers. It is also a guardrail fix.

### W2. International remote roles

Every intake step is pinned to Sydney, NSW or Australia today:

| Step | Location rule now |
|---|---|
| SEEK | `in-All-Sydney-NSW` |
| Jora | "Sydney NSW" |
| Workforce Australia | NSW |
| Workable | `location=Sydney, Australia`, filtered to NSW, and its `workplace` field is never read |
| Employer ATS boards | `sydney\|nsw\|new south wales\|remote: au\|australia`; no location means dropped |
| Employment Hero, UNSW list | `NSW\|New South Wales\|Sydney`; JSON-LD `telecommute` becomes "Remote", which fails the filter |

So no remote role at an overseas employer reaches `raw/`, except by pasting it, `ingest-url` or
the Indeed connector. Even "Remote, Australia" roles are dropped by three of the readers.

The change, in order:

1. **W1 first.** No overseas form is read before it is done.
2. **A remote search track.** It gets its own location rule, separate from the Sydney rule, and
   keeps the ad's stated country or time-zone condition word for word. Widening the existing
   filter to everything would also bring in on-site roles in Dublin and Austin. The new rule
   accepts `remote` together with a country list Danny chooses, or "anywhere" or "worldwide".
   Connects to `profile.ts` (a `remote` block in `search.json`, off unless set), `employers.ts`,
   `workable.ts` (read `workplace`), `extract/jobposting.ts` (keep `applicantLocationRequirements`),
   `employment-hero.ts` and `unsw-employability.ts`.
3. **"Not open to you" for a residency condition.** An ad requiring residence in, or authorisation
   for, a country other than Australia gets a `restricted` stamp, exactly as `restricted.ts`
   stamps student-only roles. Ambiguity stays visible, and only the ad's own sentence decides.
   Every consumer already stops on the stamp: the pre-filter, the autopilot, letters and the
   hand-over list.
4. **The scorer sees the condition.** `standingFacts` gains the role's location condition beside
   Danny's work rights, so "must be authorised in the US" scores as unmet, not as a strong fit.
   Time-zone overlap is noted in the gaps, never as a claim about him.
5. **Pay in other currencies.** In `pay.ts`, a bare `$` on a role outside Australia is an unknown
   currency, not AUD. "C$", "S$", "CHF" and "¥" join the foreign list. A salary question on a
   form for a role outside Australia is held, because the recorded salary answer names no currency.
6. **Foreign places get no distance.** `distance.ts` places "Liverpool, United Kingdom" at its
   NSW namesake today, and so do Camden, Greenwich, Kensington, Richmond, Windsor, Canterbury
   and Auburn. It needs a list of countries and US state codes that suppresses the distance. The
   `location:remote` filter should also show the country condition beside it.
7. **Letters.** The writer's "I am an Australian citizen" sentence may be true, but to a US employer
   it reads as an answer to their condition. Say it only for Australian employers, or where the
   ad asks.
8. **Sources.** Remotive, Remote OK, We Work Remotely, Himalayas, Working Nomads and Arbeitnow
   publish remote roles, and none has been measured. Probe each one's robots.txt and payload
   with **Node's fetch**, the client the step will use, not curl (the Prosple lesson of
   3 November). Check whether it gives a full body or only a mention; a mention is never a RawAd.
   Write an adapter only against the payload that came back.

- **What stays the same:** the autopilot sends only through SEEK, so an overseas employer's ATS
  role becomes a hand-over and Danny sends it himself.
- **Done when:** a dry run of the remote track names each role kept and dropped with its reason,
  and prints a count per source, zeroes included.
- **Payoff:** money, through more supply of software and data roles. It is untested: the
  interviews on record all came from Australian employers.
- **Narrow it to what a junior can win.** One remote board's 2025 data puts about 85% of remote
  postings as restricted to one country, under 4% open anywhere and about 15% junior, with
  Australia about 1.5% of postings. Engineering and data are 38%; financial services and
  insurance are 7 to 9%. So the track should look for software and data roles open to Australia,
  APAC or anywhere, and nothing else. It is the lowest-payoff money workstream, after W12 to W16.
- **Tax and super:** an Australian resident declares worldwide income, and a foreign employer
  usually owes super for work done in Australia (ATO). A contractor arrangement means Danny
  pays his own super and tax, which the lowest acceptable pay should allow for.
- **Decisions it needs:** which countries or time zones he will work for, the lowest pay in a
  foreign currency, and whether contractor or employer-of-record arrangements are acceptable.

### W3. Waiting for your answer (approved 30 October, not built)

Lists the form questions that are holding prepared applications back, on the To do page and in
the 6pm email, so Danny can answer them in one place. Today a refused role waits seven days
under the honesty memory, until a session happens to ask.

- **Connects to:** `apply/honesty.ts` (put `answer_key` on a refusal), a new
  `server/src/awaiting-answers.ts`, `POST /api/todo/answers` (writes the operator-owned
  `apply-answers.json`, only the keys USER.md withholds, as now), `todo.ts` and
  `evening-digest.ts`. The design file has the four build steps.
- **Done when:** a role held on one question appears on To do with that question, and answering
  it there lets the next cycle send it.
- **Payoff:** money. It is the highest-value item that is ready to build.

### W4. Fresh ads

Sends made 0 to 1 days after Seeker first saw the ad took 8 of the 9 interviews on record. That
is confounded with month and channel, but it is the one outcome Seeker has measured.

- **Keep the posted date.** Every ATS adapter in `extract/ats.ts` and the JSON-LD reader extract
  `posted_at`, and `extract/employer-ad.ts` drops it. Add `posted_at?` to `RawAd` and the
  schema, carry it through `employer-ad.ts`, `unsw-employability.ts` and `employment-hero.ts`,
  and show it on the role as "posted", separate from "first seen". SEEK and Jora, which supply
  most ads, need their page's listing date read in `scrape.ts` and `jora.ts`.
- **A posted-date gate would be a new question, not a plumbing fix.** `maxDaysSinceFirstSeen`
  measures from `scraped_at` alone, deliberately ("is it worth a slot", per CLAUDE.md). Letting
  it read `posted_at` would change what it measures. If wanted, that is a separate, stop-only
  field (`maxDaysSincePosted`, off when absent), with CLAUDE.md updated in the same change.
- **The 14-day first-seen limit** (`maxDaysSinceFirstSeen`) is built and off on the Pi.
  CLAUDE.md records that at 14 it stopped 247 roles and left 50, none in his first four fields.
  That is Danny's decision.
- **Done when:** an employer-board role shows its posted date and a SEEK role shows its listing
  date, and an old record with neither says "not recorded".
- **Payoff:** money.

### W5. Turning interviews into offers

Danny has had nine or more interviews and no recorded offer.

- **Prep that quotes more.** `prep-docs.ts` quotes the email and the blocks. It should also quote
  the evaluation's gaps ("be ready to discuss"), the ad's own application questions and the
  employer's own about-us text. It is quote-only, so it carries no guardrail risk.
- **Interview debrief.** After each interview Danny writes what was asked, what landed and what
  to change. A new operator-owned file, `sync/<slug>/debriefs.json`, written only by the
  dashboard and held back in `scripts/sync-pi-plan.mjs` like the other operator files. It is
  served through `resolveDirs`, shown beside the role's stages, and quoted by `prep-docs.ts` the
  next time that employer or that question comes up. Its questions can become story-bank
  headings, which he fills in himself. It composes nothing and reaches no model.
- **Calendar file.** A downloadable `.ics` for a confirmed interview. Stages are date-only, so this
  needs an optional time and IANA time zone on `Stage` in `server/src/stages.ts`. A date with no
  time stays an all-day entry. No calendar account is connected.
- **Done when:** the prep document for a second-round interview quotes the first round's debrief.
- **Payoff:** money.

### W6. More supply from sources already allowed

- **Schedule `ingest-email`.** It exists and is in no script or timer. Add it to `pi-daily.sh`.
- **A count per track in the 6pm email.** CLAUDE.md says supply, not the cap, is what binds.
- **Employer boards he chooses.** `npm run ats-links` prints 58 employers on the Pi's data whose
  boards are not in `employers.json`, among them RecordPoint, Heidi, Sitemate, REA and the RBA.
  Adding them is his act, through the dashboard's Add employer.
- **More ATS readers, measured first:** SuccessFactors, PageUp, Oracle, Cornerstone, Avature,
  Teamtailor and JobAdder, each probed for robots.txt and payload before an adapter is written.
  Their roles still end as hand-overs.
- **Payoff:** money.

### W7. Matching fixes that cost sends

- **"Associate Software Engineer" is not read as early career.** `role-families.ts` matches
  "associate" only in "summer associate". Fix it, with a case.
- **Split company names break the cooldown.** `companyKey` reads "Swipe Jobs" and "swipejobs" as
  two employers, so a second application inside the 14-day cooldown is possible. The server's
  mirror in `server/src/ledger-keys.ts` has to change too, under the drift test.
- **Freshness should read the block digests.** `research/fresh.ts` checks the research digest and
  `DOCUMENT_STANDARD`, not `sot_block_hashes`, so a document resting on a block Danny has since
  changed still counts as fresh. Reading them makes `stale.ts`'s finding a stop at send, which is
  what CLAUDE.md says a superseded fact must not slip past.
- **Unrecognised form questions.** `docs/auto-apply.md` lists "map an unrecognised question onto
  an existing answer key" as not built. Count the questions still held after the 4 November
  "for forms" lines before building, because W3 may cover most of them.
- **Payoff:** money.

### W8. A record of exactly what was sent

The ledger records the resume's filename and nothing about the letter or the answers. After a
regeneration, nobody can say which version an employer saw.

- **Change:** optional digests of the resume, letter and form answers on `LedgerEntry`, written by
  the driver and by "I sent it". Old entries stay filename-only and are never backfilled.
- **Connects to:** `apply/ledger.ts`, `seek-driver.ts`, `markSentByHand` in `server/src/handovers.ts`,
  and the pack in `applications/<id>/`.
- **Payoff:** evidence, for the interview that asks about the letter.

### W9. Keep the Pi from losing the record

The submission ledger is irreplaceable, and the backups sit on the same SD card.

- **Backups off the card**, with a weekly tier and a restore test. The off-Pi backup code lives in a
  separate repository and stays inert until `BACKUP_OFFSITE_REPO` and its credentials are set.
- **Disk:** a build-cache prune, rotation of `sync/logs`, archiving raw ads older than 90 days
  (31,000 on the card), and a deploy `--rollback`.
- **One way to install the timers.** The root-scope copies still double-fire, and removing them
  needs his sudo.
- **The Kubernetes safety net:** Terraform import of DNS and Tailscale, R2 buckets and state, the
  privacy page naming R2, the "Backups leave the Pi" section of CLAUDE.md, then stages 2 to 9.
  Every step past stage 1 waits on his tokens. The later stages are also the infrastructure
  project on his skills-to-build list, so they double as evidence.
- **Payoff:** evidence, plus protection of the ledger. A lost ledger means applying to the same
  employers twice.

### W10. Small security and integrity fixes

- `isPrivateAddress` does not refuse 198.18.0.0/15 or 192.0.2.0/24.
- `ingest-url.ts` replaces a raw ad already on disk, against `write-raw.ts`'s rule that a known id
  keeps its first-seen date.
- `scripts/run-nightly.ps1` runs `claude -p` without checking `claudeCliProfiles`, so a friend's
  profile could be scored on Danny's subscription.
- Smaller, from the smarter-applications ledger: saving only a letter's greeting refreshes
  `updated_at`; the laptop door lacks the mailbox half; the vault pull has no size limit and no
  lock against overlapping runs.
- **Personal data in logs:** registration logs usernames and IP addresses, and the digest and
  mailbox steps log mail subjects.
- **Payoff:** none directly. These are rule-keeping fixes, cheap and worth doing beside other work.

### W11. Lower priority, each worth doing only if it stays honest

- **Rejection patterns:** a view over SEEK's screening feedback and the employers' own sentences,
  by question, with counts and dates. It changes no score.
- **Gaps across roles:** count the `gap_analysis` requirements across in-field roles, with the
  roles behind each count. It shows where a project would pay. It suggests no fact, and a
  completed project goes into USER.md only by Danny's hand, as `block:study-*` or a project,
  never as employment.
- **Job-ad safety notes:** quote an ad's request for payment, bank details or identity documents
  up front, and flag commission-only pay, with a link to Scamwatch. No match means "nothing
  found", never "safe".
- **A labelled scoring set:** about 100 ads Danny scores by hand, to test whether the 60 floor is
  right. It needs about an hour of his time.
- **Split CLAUDE.md:** rules under 300 lines, with history moved to `docs/decisions/`. Every session
  loads all 3,600 lines.
- **A user study before UI work:** the research folder asks for one before any new screen. For one
  user, that means Danny timing a week of his own To do and hand-over use first.

### W12. A graduate-programme calendar

Every 2027 actuarial, insurance and bank intake the research found closed between March and
August 2026 (Taylor Fry 11 March, IAG 2 April, CommBank 21 April, QBE 18 August). The 2028
rounds are likely to recruit from about February to August 2027. The only software progressions
on record were graduate programmes. Government windows are wider: ASD accepts a degree finished
within five years, and NSW's 2027 intake took degrees finished from June 2024. Taylor Fry asks
for applicants "graduating within the next 12 to 18 months", which may exclude a late-2025
graduate.

- **Change:** `profiles/<slug>/programmes.json` is an authored list, written by Danny like
  `employers.json`, of the programmes he wants watched: employer, programme, page URL. A weekly
  step reads each page through the guarded fetch, after robots.txt, and records in
  `sync/<slug>/programme-watch.json` whether the page reads as open or closed, the sentence that
  says so, any close date, and the eligibility sentence word for word, with the date it was read.
  It never decides eligibility: the graduation-window sentence is quoted, as `restricted.ts`
  quotes a student-only sentence. A page that will not read says so.
- **Connects to:** `extract/guarded-fetch.ts`, the To do page and the evening email (a programme
  that turns open is listed the same day), and `DeadlineBadge.tsx`.
- **Done when:** a programme page that changes from closed to open appears on To do that day,
  with the quoted sentence.
- **Payoff:** money, and time-sensitive: it has to run before February 2027.

### W13. A hand-send queue

Applications Danny sent himself drew 12.5 interviews per 100 since 1 October, against 3.4 for the
autopilot, and the autopilot has drawn no in-field interview from 64 decided. On 2 November, 87
in-field roles at 60+ sat unsent, and when they were checked only 4 of 73 were actually sendable.
The others were closed, already sent, or not open to him.

- **Change:** To do shows at most five roles at a time, chosen as: in his first four fields,
  early career, first seen in the last seven days, and not held, sent or inside an employer's
  cooldown. Each one is rechecked as live that day (liveness for those ids, on demand) and
  checked for a restriction the ad states. Each has a pack ready from "Make my application",
  prepared ahead under the daily ceiling, so he only has to read it and send. Freshest first.
- **It never submits.** "I sent it" stays the only way a role leaves the queue, and a closed or
  ineligible role he marks leaves too.
- **A ready pack is a hold, deliberately.** A pack from "Make my application" holds its role
  (`apply/held.ts`): it counts against the employer for `employerCooldownDays` and stops the
  autopilot sending to that employer. That is wanted, because the autopilot should not compete
  with his own application at the same employer. But a queued role he will not send must not
  block that employer for 14 days, so marking it "not sending" has to settle the hold. Only his
  own act settles a hold, and this mark is that act.
- **Same-day liveness needs a new entry point.** `liveness.ts` walks the pre-filter queue, which
  scored roles have left, and `recheck-closed.ts` touches only roles over 30 days old. The queue
  needs a check of its five ids on demand, under the same closure rules.
- **Why hand-sent converts better is not settled.** Hand-sent applications went to employer
  boards, graduate programmes and roles he chose. The autopilot's went through SEEK Quick Apply,
  with its must-have filter, and into the client and operations families widened on 28 October.
  So the gap may be channel and selection, not who pressed Submit: the roles only reachable by
  hand are the ones that convert. Either reading points to the same queue.
- **Connects to:** `server/src/handovers.ts` (ranking), `make-application.ts` and the packs in
  `applications/<id>/`, `liveness.ts`, `restricted.ts`, `todo.ts`, and the W7 fixes.
- **Done when:** a week's queue holds only live, eligible roles, and each one sent leaves through
  "I sent it".
- **Payoff:** money. It is the biggest measured lever, on a small sample.

### W14. A referral target list

The career-ops report ranks referrals second. `network.json` has never been created, so Seeker
has never shown anyone he knows. At one US firm, referred candidates were 6% of applicants and 29%
of hires. About 30% of Australian recruiting employers use word of mouth.

- **Change:** once Danny uploads `Connections.csv`, To do gains a weekly list of employers with
  in-field roles on the board, whether each is advertising now, and the connections who list that
  employer, matched by the exact employer key. It writes no message and suggests no wording: the
  network rule in CLAUDE.md forbids composing a message to a connection.
- **Connects to:** `server/src/network.ts`, `server/src/ledger-keys.ts`, `todo.ts`.
- **Done when:** the list names each match with the role that put the employer on it.
- **Payoff:** money.

### W15. Assessment practice and an outcome record

No status record has ever reached Interviewing or Offered, so the offer rate cannot be measured.
Coached practice on ability tests raised scores by d = 0.70, against 0.24 for practice alone (a
meta-analysis of 134,000 test-takers, median 2.5 hours of coaching). 23 assessment emails had
been labelled by 18 October.

- **Change:** `prep-docs.ts` reads the assessment format from the invitation's quoted sentence
  (numerical, verbal, logical, situational judgement, coding, one-way video) and links the
  publisher's own practice pages from a fixed list in code, written by a person. Stages gain an
  "interviewed" and a result, chosen by Danny, and `outcomes.ts` counts interviews and offers from
  them. A private record of each assessment and its result sits beside the debrief (W5).
- **Connects to:** `prep-docs.ts`, `server/src/stages.ts`, `outcomes.ts`, W5's `debriefs.json`.
- **Done when:** an invitation to an online test produces a prep document with practice links
  for that format, and the outcomes view shows interviews and offers from his entries.
- **Payoff:** money.

### W16. A weekly plan and progress page

In a randomised trial with 1,097 young jobseekers, filling in a written plan raised applications
15%, offers 30% and employment 26%, with no extra hours searched. Weekly text reminders and peer
support added nothing on top.

- **Change:** an operator-owned `sync/<slug>/weekly-plan.json`, written only from the dashboard,
  holds the plan Danny writes each Monday. Beside it, the week's counts by channel: autopilot,
  hand-sent, graduate programme and referral, as sent, replies, assessments, interviews and
  offers, zeroes included. No reminders.
- **Connects to:** `analytics.ts`, `outcomes.ts`, `channel-report.ts`, the ledger's
  `authorised_by`, and `sync-pi-plan.mjs` (operator file, held back).
- **Payoff:** money.

### W17. A decision about the autopilot in his own fields (not code)

The autopilot sends only through SEEK, and on in-field roles it has drawn 0 interviews from 64
decided. CLAUDE.md records that SEEK's terms prohibit automated applications. The consent text
says so, and Danny agreed to it. The realistic risk is a restricted account, which would remove
his main Australian channel. The options:

- keep it as it is;
- keep the autopilot for client and operations roles (the income widening of 28 October), and
  send in-field early-career roles through W13 instead;
- stop it.

Danny decides. No code changes until he does.

### W18. Outreach: the recruiter note, the follow-up and the speculative approach

Added 9 November 2026 at Danny's request. The research behind it is in
`docs/research/outreach-2026/notes/`. It is general information, not legal
advice.

**What the evidence says, honestly.** No study of any grade measures whether a follow-up, or a
message to the recruiter after applying, raises the chance of an interview. What exists is
employer opinion. In SEEK's 2026 research (6,000 Australians), 70% of employers saw a follow-up as
positive and 78% preferred email. In a 2017 US survey of 300+ HR managers, 65% said to follow up
within two weeks. Speculative approaches do lead to hires in Australia: Jobs and Skills Australia's
2025 employer survey found 12% of recruiting employers were approached directly, and 16% of those
that filled a vacancy hired that way. But that is mostly casual and easy-to-fill work, and 81% of
professional roles are filled by application then interview. So in Danny's fields the realistic
aim of outreach is a conversation or a referral into a formal process, not a way around it. That
is an inference, not a measurement. The workstream is cheap, because `outreach.ts`,
`followups.ts` and `contacts.ts` already exist, and its payoff is unmeasured. J1's counts by
channel are how it gets measured.

**What the rules allow.**

- **Spam Act 2003.** Its consent and unsubscribe rules apply to "commercial electronic messages",
  and its meaning of "services" excludes work under a contract of service, so an email asking for
  a job is arguably outside the Act. Nothing has settled this either way. Offering contract or
  freelance work plausibly is inside it. Every message therefore names Danny, gives his contact
  details and says "if you'd rather I didn't write again, just say so". Such a reply is recorded,
  and that address gets nothing more (the Act allows 5 business days).
- **Where the address came from decides everything.**
  - A follow-up to an application already sent is the strongest position.
  - An address the employer printed (in the ad, on its careers page, or a reply it sent) may be
    written to about hiring.
  - **An address Hunter or a naming pattern built is never emailed cold.** Publication alone never
    implies consent (Spam Act Sch 2 cl 4(1)), and `outreach.ts` already says a cold email to a
    constructed guess "is a mistake nobody can take back". Such an address is a lead for Danny
    to confirm, as step 6 already treats it.
- **LinkedIn's User Agreement, section 8.2,** bans automated methods to "send or redirect
  messages", and bans browser extensions that do. Danny pasting a drafted note and sending it
  himself is fine. Seeker never opens, drives or reads LinkedIn. Free accounts get only a few
  personalised connection notes a month (a third-party estimate; LinkedIn publishes none), so
  email comes first and LinkedIn is for when no address was printed.
- **Gmail.** At 5 to 20 messages a day, what matters is the spam-report ceiling of 0.3%: two
  reports out of twenty is 10%. So volume stays low, and nothing goes out in bulk.
- **SEEK's terms (updated 20 July 2026)** license a candidate's "personal use seeking employment
  opportunities for yourself", so emailing an address printed in an ad by hand is fine. They also
  ban automated collection of "contact details". `contacts.ts` parses addresses out of the ads
  Seeker already holds, which is that. Danny decided on 9 November 2026 to keep reading them.
- **Privacy Act.** It very likely does not apply to his own search, under the exemption for an
  individual's personal affairs. That ends if Seeker is ever sold.

**The three parts.**

1. **A note to the recruiter, the day the application goes.** When an application is sent (by
   the autopilot or "I sent it") and the ad names a person with an address or phone number
   printed in it, To do gets a "note to the recruiter" the same day. It holds a draft of at most
   four sentences: which role, that he applied today, one talking point reproduced verbatim from
   the evaluation (the `outreach.ts` construction, with no new claim), and the opt-out line. For
   an agency ad that prints a phone number, the number is shown, because agency consultants are
   usually reached by phone. Where no address is printed, the person's name and the employer are
   shown so Danny can find them on LinkedIn himself, with the draft cut to LinkedIn's note length.
2. **One follow-up, 7 to 14 days later.** `followups.ts` already drafts chases. It gains a due
   date 7 to 14 days after the send (careers services and employer surveys agree on that
   window), for roles with an address the employer printed or wrote from. It is one follow-up
   only, and none once a reply, a rejection or an opt-out is on record. To do lists the due ones,
   in-field roles first.
3. **Speculative approaches, five a week.** A weekly list of target employers: in his fields, not
   advertising a role he can apply for, and with a hiring address they published themselves (a
   careers page, a graduate team inbox, an address on their own site). It comes from
   `employers.json`, `ats-links`, W12's programme employers outside their window, and W14's
   employers. Each gets a short letter asking for a conversation about graduate or junior
   openings, not a job.
   - **Built, not written (revised 9 November 2026).** A speculative letter has no role, so the
     letter door's checks (which rest on a scored evaluation and its thresholds) cannot run on
     it. It is therefore assembled the way `outreach.ts` assembles a follow-up, and composes
     nothing: every sentence is fixed scaffolding that says nothing about him, a line of his
     record quoted verbatim (his `Resume summary` and up to two paid roles' `Role:` lines,
     chosen by family), or the employer's own sentence quoted verbatim from a page that
     `research/employer-facts.ts` already verified as the employer's. No model call. A figure
     appears only where the quoted line holds it.
   - **The address comes from the employer's own site (Danny, 9 November 2026).** A weekly
     step reads the employer's careers and contact pages (robots.txt first, the guarded fetch,
     the host the employer-host rule accepts) and keeps a `mailto:` address on the employer's
     own domain, preferring a careers, graduate, talent, recruitment or HR local part, with the
     page it was found on. An address in a SEEK ad is not used for a speculative letter.

**Sending: drafts only (Danny's decision, 9 November 2026).** Seeker keeps having no outbox.
Option (a) below is what is built. Option (b) is kept only as a record of what was decided against.

- **(a) Drafts only (the current rule).** Each draft opens in Gmail as a `mailto:` or a saved
  draft, and Danny presses Send. Saving a Gmail draft is a new mailbox write and needs its own
  line in the rules, as the labeller's two writes do.
- **(b) Approve, then Seeker sends. Not chosen.** Danny reads each message on To do and presses "Send this",
  one message per press, and it goes through his own mailbox. The rules: never unattended and
  never in bulk; at most 10 a day; never to a constructed address; never twice to the same
  person about the same role; recorded before sending and idempotent on the message id; an
  opt-out reply stops that address for good. This reverses "Seeker has no outbox" in
  `outreach.ts` and step 9f's "never sent", so CLAUDE.md changes in the same commit.

LinkedIn stays by hand under both.

**A record of approaches.** An operator-owned `sync/<slug>/outreach.json`, written by "I sent it"
on a note, follow-up or speculative letter (or by the send in option (b)). It records employer,
person, address source, kind and date, never the message body from his mailbox. It is held back in
`sync-pi-plan.mjs`. The employer cooldown reads it, so a speculative letter and an autopilot
application do not reach the same employer in the same fortnight, and J1 counts approaches and
replies by kind.

- **Connects to:** `server/src/outreach.ts`, `pipeline/src/followups.ts`, `pipeline/src/contacts.ts`
  (address sources), `extract/guarded-fetch.ts` and the employer-host rule (the speculative
  address), `research/employer-facts.ts` (verified employer quotes),
  `research/employer-facts.ts`, `todo.ts`, `evening-digest.ts`, `employerCooldownDays`, and
  `mail.ts` or the Himalaya client for option (b).
- **Done when:** a sent agency application with a printed consultant address shows a note on To
  do the same day, and no draft is ever offered to a constructed address.
- **Payoff:** money, unmeasured. It is cheap because most of the parts exist.

## 4. Things only Danny can do

These are the items in the reports that are his acts, not code. Each is listed because a send or
an interview depends on it.

- Agree to the auto-apply wording `2026-10-18.1` on Settings, if not yet done on the Pi. Without it,
  "why this role" answers stay held.
- Upload LinkedIn's `Connections.csv` on the launchpad, then ask the people it finds for referrals
  (the career-ops report ranks this second).
- Install the staged exemplars and Motivation lines on the Pi.
- Decide on "three years" of AI-assisted development (9 of 22 exemplars held) and "three months" at
  Harbourline Tax (61 old letters refused): record each in a block, or keep the refusal.
- Verify right to work with SEEK Pass.
- Set "Notify me" on SEEK Grad for QBE, Suncorp, IAG and PwC, and put February 2027 in the diary
  for Taylor Fry and the 2028 graduate rounds.
- Make a personal access token for the vault pull.
- Check how SQL and Jira appear in his record, and add them only if they are true.
- Answer the Harbourline Tax open questions.

## 4a. Weekly workflows: Danny's acts, and what Seeker prepares

These are the habits his record and the research say move interviews. Seeker prepares; Danny acts. Nothing here composes a message to a connection, submits an employer's form, or infers a stage.

### J1. Monday plan (30 minutes)

1. **Seeker** shows last week by channel (autopilot, hand-sent, graduate programme, referral): sent, replies, assessments, interviews, from the ledger and mailbox signals, zeroes included.
2. **Danny** writes this week's plan in his own words: how many hand-sends, which three target employers, which assessments to practise, and one thing to change. It is stored in an operator-owned file (W16).
3. **Danny** checks that the 6pm email arrived on each of the last seven days. A missing day means something broke (W9).
4. **Seeker** sends no reminders. The trial found they added nothing on top of the plan.

- **Evidence:** a written plan raised offers 30% and employment 26%, and SMS reminders added nothing (randomised trial, [Abel et al.](https://www.aeaweb.org/articles/pdf/doi/10.1257/app.20170566)); skills plus motivation is what works (meta-analysis, [Liu et al.](https://research.monash.edu/en/publications/effectiveness-of-job-search-interventions-a-meta-analytic-review/)).
- **Connects to:** new W16; `analytics.ts`, `outcomes.ts`, `channel-report.ts`.
- **Payoff:** money.

### J2. Daily reply triage (15 minutes a day, about 1.5 hours a week)

1. **Seeker** labels the mailbox every 15 minutes and lists each reply that asks for something on To do, with its quoted sentence and a next-steps document (existing).
2. **Danny** answers each ask the same day: books the interview, starts the assessment, sends the requested document. He uses Seeker's follow-up draft as a starting point and sends it himself.
3. **Danny** records the stage and its date on the role's diary. Seeker proposes; he clicks.
4. **Seeker** shows overdue asks first in the 6pm email (existing).

- **Evidence:** first positives arrive a median 1.7 days after sending, and on 2 November nine asks were overdue (internal measurement, career-ops gap (private report)); one invitation's sessions filled within hours on 6 October ([CLAUDE.md](../CLAUDE.md)).
- **Connects to:** To do, `followups.ts`, `prep-docs.ts`, stages.
- **Payoff:** money.

### J3. Hand-send block (two sittings of 60 minutes, Tuesday and Thursday)

1. **Seeker** lists at most five hand-overs: in-field, early-career, first seen in the last seven days, rechecked live, eligibility read from the ad's own sentence, with a pack from "Make my application" (new W13).
2. **Danny** opens each ad and confirms it is open and that he is eligible. A closed or ineligible role is marked so it leaves the list.
3. **Danny** reads the resume and letter, edits anything that does not sound like him, and answers the form's motivation and story questions in his own words.
4. **Danny** submits on the employer's site. On Greenhouse, Lever, Ashby or Workable the desktop app may fill fields, and never presses Submit.
5. **Danny** presses "I sent it", which writes the ledger first (existing).
6. For an international remote role (W2, after W1), **Danny** reads the ad's country or time-zone condition and applies only where he meets it.

- **Evidence:** 12.5 interviews per 100 by hand against 3.4 by autopilot since 1 October, and all four in-field interviews were hand-sent (internal measurement, small sample, career-ops gap §1 (private report)); only four of 73 listed roles were truly sendable on 2 November, so the recheck in step 1 is required (applications to send (private report)).
- **Connects to:** new W13; `make-application.ts`, `server/src/handovers.ts`, `recheck-closed.ts`, W7.
- **Done when:** a week's list contains only live, eligible roles, and each one sent leaves the list through "I sent it".
- **Payoff:** money.

### J4. Referral and target list (90 minutes, in six 15-minute pieces)

1. **Danny** uploads LinkedIn's `Connections.csv` once (spec §4), and again each month.
2. **Seeker** shows a target list: employers with in-field roles on the board, whether they are advertising now, and the people in his export who list that employer, by exact employer key (new W14). It writes no message.
3. **Danny** chooses three people a week, favouring acquaintances over close friends, and writes to each in his own words, asking for advice about the team rather than for a job.
4. **Danny** records what happened in the role's notes. A person who offers to refer him gets the role's link and the resume he chooses.
5. **Seeker** never composes, sends or schedules a message to a connection, and never stores their email addresses (existing rule).

- **Evidence:** moderately weak ties produced the most job mobility, more so in digital industries (randomised trial, [Rajkumar et al.](https://ide.mit.edu/insights/new-publication-mit-harvard-and-stanford-scientists-show-weaker-ties-are-more-beneficial-for-job-seekers-on-linkedin/)); referred applicants 6% of applicants and 29% of hires at one firm (observational, [Brown et al.](https://resources.newyorkfed.org/medialibrary/media/research/staff_reports/sr568.pdf)); about 30% of Australian employers use word of mouth (government survey, [JSA](https://jobsandskills.gov.au/sites/default/files/2023-05/recruitment_methods_-_australia_3.docx)); the LAMP list method has no outcome evaluation (anecdote, [Columbia SPS](https://sps.columbia.edu/node/7253)).
- **Connects to:** new W14; `server/src/network.ts`, the employer key in `ledger-keys.ts`.
- **Payoff:** money.

### J5. Graduate and off-cycle programme watch (15 minutes a week; 45 minutes a week from February to August 2027)

1. **Seeker** keeps a calendar of target programmes with each published open and close date, graduation window, degree and work-rights criteria, the source and the date last checked; unknowns stay unknown (new W12).
2. **Danny** sets "Notify me" on SEEK Grad for each target employer and diarises February 2027 for Taylor Fry and the 2028 rounds (spec §4).
3. **Danny** reads each programme's eligibility text on its own page when it opens and records whether a late-2025 graduate may apply. Government programmes are checked first, because their windows appear wider. Most 2027 dates and windows in this report were read from search summaries and third-party listings, not the programmes' own pages, so none is relied on until rechecked.
4. **Seeker** lists rolling and off-cycle intakes as they are found, such as bank technology associate programmes and mid-year openings, in the same calendar.
5. In the window, **Danny** applies within the first week of opening.

- **Evidence:** all 2027 windows found closed between March and August 2026 (observational, programme pages, [Taylor Fry](https://www.taylorfry.com.au/graduate-program/), [QBE](https://www.qbe.com/au/careers/graduate/the-program)); ASD accepts degrees completed within five years ([ASD](https://asd.gov.au/careers/im-starting-my-career)); off-cycle programmes exist ([Alinta](https://www.alintaenergy.com.au/about-us/careers/graduate-program); [CommBank](https://www.commbank.com.au/about-us/careers/graduate-intern-programs/cyber.html)); the only software progressions on record were graduate programmes (internal, [CLAUDE.md](../CLAUDE.md)).
- **Connects to:** new W12; `DeadlineBadge.tsx`, `restricted.ts`, the evening email.
- **Payoff:** money.

### J6. Adjacent-role review (20 minutes a fortnight)

1. **Seeker** lists the in-field titles that replied to him and adjacent titles found on the board that no track claims, with counts, such as support, junior analyst and associate roles.
2. **Danny** adds or removes words from his search tracks. A track is a search preference, never a claim about his experience.
3. **Seeker** prints the per-track count in the 6pm email (W6), zeroes included.

- **Evidence:** suggesting adjacent occupations widened searches and raised interviews, mostly for narrow searchers (randomised trial, [Belot et al.](https://docs.iza.org/dp10068.pdf)); ReadyTech keeps support as its "open door" for entry-level staff (anecdote, [ACS Information Age](https://ia.acs.org.au/article/2025/-we-hire-fewer-entry-level-engineers---aussie-firms-on-ai-impact.html)).
- **Connects to:** `profile.ts` tracks, `search.json`, W6.
- **Payoff:** money.

### J7. Assessment practice (2 hours in a week with a pending test or video interview; 1 hour otherwise)

1. **Seeker** reads the format from the invitation's quoted sentence (numerical, verbal, logical, situational judgement, coding or one-way video) and links practice for it in the next-steps document (new W15).
2. **Danny** practises that format in timed sessions and records each attempt and result in a private assessment record.
3. In a quiet week, **Danny** practises the formats graduate programmes use, so the 2028 cycle does not find him cold.
4. **Danny** does not use AI during a live test or interview. Employers report it as the commonest misconduct and are adding in-person checks.

- **Evidence:** coached practice d = .70 against .24 uncoached (meta-analysis of mixed designs, [Hausknecht et al.](https://ecommons.cornell.edu/server/api/core/bitstreams/4fbba765-0d9c-4940-8492-66fecaca5227/content)); undisclosed AI use in interviews was 61% of reported misconduct (employer survey, [ISE 2025](https://ise.org.uk/knowledge/insights/513/ise_top_10_stats_of_2025_you_need_to_know/)); graduate selection runs online tests, a one-way video, then an assessment centre ([DFAT](https://www.dfat.gov.au/careers/dfat-aps-careers/graduate-program/application-and-selection-process); [ATO](https://www.ato.gov.au/careers/graduate-and-entry-level-programs/ato-graduate-program/apply-for-the-ato-graduate-program)).
- **Connects to:** new W15; W5; `prep-docs.ts`.
- **Payoff:** money.

### J8. Interview debrief (20 minutes after each interview)

1. **Danny** records the interview stage and its result on the role (new W15), and writes a debrief: what was asked, what landed, what to change (W5's `debriefs.json`).
2. **Danny** turns any question he answered poorly into a story-bank heading and writes the answer himself.
3. **Seeker** quotes the debrief in the next prep document for that employer or that question, and counts interviews and offers from his entries, so the offer rate can be measured.

- **Evidence:** interview coaching raised ratings (randomised trial, [Tross & Maurer](https://zendy.io/title/10.1348/096317907x248653)); no interview or offer status was ever recorded in 108 records (internal, career-ops gap §1 (private report)).
- **Connects to:** W5, new W15, `story-bank.ts`, stages.
- **Payoff:** money, and evidence for the job record.

### J9. Note to the recruiter (5 minutes per application, the same day)

1. **Seeker** puts a "note to the recruiter" on To do the day an application goes, when the ad
   prints a person's address or phone number (W18).
2. **Danny** reads the four-sentence draft, changes anything that does not sound like him, and
   sends it from Gmail. For an agency ad with a number, he calls instead.
3. Where no address is printed, **Danny** finds the named person on LinkedIn himself and sends the
   short version by hand. Seeker never touches LinkedIn.
4. **Danny** presses "I sent it" on the note, so the follow-up waits on it and the employer
   cooldown counts it.

- **Evidence:** none measured. Employer opinion favours a short, relevant contact (SEEK 2026
  research); recruiter opinion is mixed about pushy ones. Graded anecdote.
- **Payoff:** money, unmeasured.

### J10. One follow-up (15 minutes a week)

1. **Seeker** lists follow-ups due 7 to 14 days after a send, to an address the employer printed
   or wrote from, at most one per application, in-field roles first (W18).
2. **Danny** sends each one he agrees with, or dismisses it.
3. A reply, a rejection or an opt-out ends the chase for that role.

- **Evidence:** employer surveys only (SEEK 2026: 70% see a follow-up as positive, 78% prefer
  email). No outcome study.
- **Payoff:** money, unmeasured.

### J11. Speculative approaches (1 hour a week, five letters)

1. **Seeker** lists five target employers in his fields that are not advertising a role he can
   apply for and that publish a hiring address on their own site, each with a speculative
   letter built from his record's own lines and the employer's own words (W18).
2. **Danny** reads each letter, checks the employer page it cites, and edits it.
3. **Danny** sends it from Gmail, asking for a short conversation about
   graduate or junior openings, not for a job.
4. If someone replies, J4's advice-seeking applies: he asks about the team, and a referral is the
   aim.
5. No second letter to the same employer within 90 days, and none after an opt-out.

- **Evidence:** in Jobs and Skills Australia's 2025 survey, 16% of employers that filled a vacancy
  hired a direct approach, mostly for easy-to-fill and casual work; 81% of professional roles go
  through application and interview. Graded observational, and weaker for his fields.
- **Payoff:** money, unmeasured. Best for startups and smaller firms without graduate programmes.

### Weekly total

| Workflow | Time per week (inferred) |
|---|---|
| J1 Monday plan | 30 minutes |
| J2 Reply triage | 1.5 hours |
| J3 Hand-send block | 2 hours |
| J4 Referrals | 1.5 hours |
| J5 Programme watch | 15 to 45 minutes |
| J6 Adjacent roles | 10 minutes |
| J7 Assessment practice | 1 to 2 hours |
| J8 Debriefs | 20 minutes per interview |
| J9 Recruiter notes | 5 minutes per application |
| J10 Follow-ups | 15 minutes |
| J11 Speculative approaches | 1 hour |
| **Total** | **about 9 to 11 hours** |

The time budgets are estimates; no source gives time per week for these activities. The
evidence grade for each is in the research report (private, not part of this repository).


## 5. Dropped, with the reason

**Outreach that breaks a rule or the platforms' terms (added 9 November 2026):**

- **Sending cold emails unattended, or in bulk.** One spam report in twenty breaks Gmail's 0.3%
  ceiling, an email cannot be taken back, and no study shows a gain.
- **Emailing an address Hunter or a naming pattern built,** without Danny confirming it first.
- **Automated LinkedIn messages, connection requests or profile lookups,** including through a
  browser extension (User Agreement section 8.2).

**They break a rule in CLAUDE.md:**

- **Referral and InMail drafts to connections** (mega L5, R3, comprehensive gap 28). `network.ts`
  and CLAUDE.md say nothing composes a message to a connection, and nothing may be added that
  does. The network match stays a prompt for Danny to ask in his own words.
- **Model-written LinkedIn headline and summary suggestions** (R4). This is prose about him with no
  door. The honest version is a copy button over his `Resume summary` and `Resume headline` lines,
  word for word, and it can be added under W11 if wanted.
- **"Evidence strength" and new scores beside the fit score** (L7, S1's extra dimensions). These are a
  second instrument on the fitness scale with no recorded method. Mixing two instruments silently
  is what CLAUDE.md forbids.
- **Follow-up tone that adapts to relationship strength** (comprehensive gaps 23 and 28). A follow-up
  reproduces talking points verbatim, and a varying tone means composing.
- **A migration that backfills old records** (`migrate-v2.ts` in the comprehensive spec). Nothing may
  stamp a date, digest or instrument onto an artefact that never recorded one.

**They serve nobody on a one-person install:** the credential wallet (A5); the marketplace profile
export (R4); adjustment support (I4; his record says none are needed); career archetypes (S3;
tracks already do this); SMS and push reminders; a separate browser extension (the desktop app
already does it); the multi-user fairness, shared intake and per-account budget items from the
September plans; desktop auto-update, tray icon and Mac and Linux builds; a read-only `seeker_todo`
MCP tool.

**There is no data or source for them:** salary benchmarks (no licensed dataset; Glassdoor's
estimates are display-only by rule); callback prediction (`outcome-lessons.ts` is the safe form);
"time per application" (nothing measures it); self-scheduling against an interviewer's calendar;
a "watch listing" button; links to retraining programmes.

**Superseded:** SEEK company profiles as a research source (robots.txt now disallows `/companies`
for AI agents); an Anthropic API reviewer (the Claude CLI route replaced it); the Applications page
split into three (To do and the hand-over list do it); per-account model budget (the $10 host
ceiling); a reviewer-lessons digest on each document.

**Code health, deferred until it blocks something:** splitting `server/src/index.ts` (4,785 lines)
into routers; workspaces and a shared types package; a linter; upgrading Electron, Vite, React and
Express; code-splitting the dashboard; the job page's sticky header and tabs; the mobile tab bar;
keyboard shortcuts; run progress over SSE; dark mode.

## 6. Order

Reordered on 9 November 2026 by the evidence in the research report.

1. W1, the work-rights fix. It is small, and it is a false statement today.
2. W13, the hand-send queue, with workflow J3. It is the biggest measured lever.
3. W12, the programme calendar. It has to run before the 2028 rounds open in February 2027.
4. W3, Waiting for your answer. Approved and ready to build.
5. W15 and W5: assessment practice, the outcome record, prep that quotes more, debriefs.
6. W14, the referral list, once Danny uploads `Connections.csv`.
7. W18, outreach, drafts only. Parts 1 and 2 first, because they reuse
   `outreach.ts` and `followups.ts`; part 3 needs the new letter shape.
8. W16, the weekly plan page.
9. W4 and W7. Small changes that each cost sends now.
10. W2, international remote, narrowed to software and data roles open to Australia, APAC or
   anywhere, after W1 and after Danny's decisions on countries and pay.
11. W6 and W8.
12. W9, once he provides the tokens.
13. W10 alongside the others. In W11, the labelled scoring set moves up, because the fit score
    currently ranks nothing.

W17 was decided on 9 November 2026: the autopilot stays as it is. W18 was decided the same day:
drafts only, SEEK ad contacts kept, speculative letters to employer-published addresses only.

## 7. How each item is checked

Every item is done only when its "done when" holds and these pass:

- the tests for the module it touches, plus a case for the failure it fixes;
- a dry run on the Pi's data where the item changes what is sent, with what it would have sent
  named role by role;
- for any new file: who writes it, whether `sync-pi-plan.mjs` carries it, and what an unreadable
  copy does (it stops; it is never read as empty);
- for a server route: `resolveDirs` on the slug, and a test that another account's profile answers
  404.

## 8. Claims withdrawn from the earlier documents

None of these were sourced, and none may be repeated as fact:

- 2-5% responses from portals and 10-15% from direct contact;
- "5-10x better odds" from emailing a hiring manager;
- 3-5x more callbacks from applying within 24 hours (Seeker's own 8-of-9 figure is the only
  measurement, and it is confounded);
- "98% of Fortune 500 use an ATS";
- keyword coverage presented as the chance of passing an ATS, and the 75% target;
- "proven callback impact" for referrals (mega spec section 12.2);
- the example analytics (13.5% against 34.8%, an "18% predicted callback rate"), the success
  targets, the response-time targets and the counts of tools studied;
- every figure in the mockup;
- the "8-40 hours" estimate for portfolio projects.
