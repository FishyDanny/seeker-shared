# Smarter applications (18 October 2026)

The long form of the "Smarter applications" section of `CLAUDE.md`. That section
holds the rules a session must keep, each with the place it is enforced; this
page holds the reasons, the arithmetic, the state the Pi was left in and the
mechanics. Where the two differ, `CLAUDE.md` is the rule and this page is wrong.

The design is `docs/superpowers/specs/2026-10-18-smarter-applications-design.md`
(the evidence and Danny's answers), and the build is
`docs/superpowers/plans/2026-10-18-smarter-applications.md`. Nothing in this work
adds a way to send an application: every rule is a stop, or a source for a
document that still lands through the doors.

## Why

Danny asked on 18 October 2026 to maximise his chance of being employed, after an
audit of what the autopilot had sent: of 19 applications after the 16 October
policy change about 14 were ones a graduate in his fields would not send, none of
about 40 in-field sends since 1 October had progressed, and the one professional
interview that month came from an application he made by hand. He would take far
fewer applications, each a real candidate, and spend $4 to $5 a day on the AI to
get them. On 22 October he made the ceiling one total for the whole host, $10 a
day (below).

## Part A: the selection gates (deployed 20 October)

Every one only stops an application.

- `client` is out of `onlyFamilies` (reversing 16 October's addition; the family
  stays for classification). Accountant and insolvency titles are another
  discipline (`otherDiscipline`), skipped only while `skipOtherDisciplines` is on.
  A title in no family is admitted only if it names work of a chosen family
  (`namesChosenWork`) **and** a chosen search track found it. "Data entry", "data
  centre/center" and "retail/warranty claims" name no chosen work (22 October,
  after a Data Centre Technician and a Retail Claims Administrator scored 80).
- The floor is `max(minScore, tailorThreshold)` (`scoreDecision`), and the
  early-career `minScore` went from 25 to 60. The repository's `tailorThreshold`
  is 60, but `config/seeker.json` is per host and `deploy-pi.mjs` excludes it, so
  the Pi's own copy is changed by the deploy order below (step 3), by hand. What a
  host holds is read on the host; this page does not state it.
- Hourly or casual ads are held outside the chosen families (`payBasisAllowed`;
  casual is read from the title and employment type only). One application per
  employer per `employerCooldownDays` (14; 0 is off), agencies included, counted
  from the ledger, SEEK's confirmations and the packs. The cap is 8 (`dailyCap`
  and `perBoardDailyCap.seek` move together), and it is not the limit that binds.
- The three fields are editable on the Settings page and through both MCP files
  (`server/src/mcp-http.ts` keeps its own list; `mcp-drift.test.ts` holds them
  equal).
- **Set on 22 October 2026**, through `writePolicySettings` at his request on the
  Pi: `client` out of `onlyFamilies`, `skipOtherDisciplines` on, two employers in
  `employerBlocklist`, `minScore` 60 and an effective cap of 8. One employer was
  added to `employers.json` through `addEmployer` as a guess (an Ashby board,
  `confirmed_by: guessed`): his choice, not a confirmed board. This records what was done on that day, not what the Pi holds
  now: read the Pi.

## The gates the final review added (22 October 2026)

All stop-only, all asked where the act happens.

- **The autopilot considers only a role still at New Match.** The `status` gate
  (`pipeline/src/apply/local-gates.ts`, outcome `skipped_status`) stops a role
  when he recorded anything but New Match on its own id, on any listing dedupe
  grouped with it (`movedListing`), or on the same employer and role under any id
  (`movedRoleKeys`, the ledger's own employer-and-role key, which is how the
  hand-over list drops a role he moved). queue.json's groups are made per run, so
  a repost found a week later is in none with the role he archived. It reverses
  the first design, under which an outcome (Archived, Withdrawn, Rejected,
  Ghosted) ended a pack's hold and the autopilot read no status: a pack he made,
  read and archived ("not this one") was sent under his name at a nameless
  employer or a fortnight on. A status file that exists and will not read stops
  the run (`recordedStatuses` throws; only `ENOENT` is nothing recorded). It is
  over-eager in one direction: a genuinely new "Data Analyst" at an employer where
  he archived one earlier is left to him, as the hand-over list already leaves
  it.
- **A pasted role is never sent.** The `pasted` gate is asked first, so the
  closed-ad sweep never loads its page and the writer prepares nothing for it. It
  stops a role whose own raw ad has `source: "pasted"` **and** one whose duplicate
  group holds a pasted listing (`Candidate.pastedCopy`): the evaluation may sit on
  a scraped listing that dedupe grouped with his paste, and he chose to handle
  that role himself. `resolveSeekSource` never sends through a pasted listing.
- **A hold ends by no liveness verdict.** The autopilot's own sweep records
  "closed" for a SEEK page whose apply control did not render in its settle,
  which a slow render looks like, and the next sweep can find the control. A
  closure that ended the hold let the autopilot send a role he was sending
  himself. A truly closed ad has no form, so holding it costs nothing; the
  hand-over list drops a closed row by its own reading.
- **The hold, status and employer rule are read again** just before a form is
  read and after it (`heldSince`), because the pause between forms is four to
  twenty-five minutes. The authorise endpoint (`server/src/apply.ts`) refuses a
  policy authorisation for a role he moved (by id, group or key), a held role, or
  an employer inside its cooldown, sent, packed or being made; a ledger, status
  file or applications directory that will not read refuses. The worker bundle
  (`server/src/worker-bundle.ts`) leaves out the same (`not_new_match`,
  `held_for_you`, `same_employer`) so a laptop does not read forms the door will
  refuse, takes each role's employer and role from its evaluation with the raw ad
  as the fallback, and reads the ledger strictly. The server's readers
  (`server/src/held.ts`, `employer-cooldown.ts`) are mirrors with drift tests.
- **`make-application` is checked at the last moment.** It reads the ledger
  (strictly; by id and by employer and role) and any policy authorisation for the
  role at the start and again immediately before `assemblePack`, and refuses with
  exit 3 if either moved. It refuses for an hour after any policy authorisation of
  the role, including one whose send stopped short, because that send may be in
  flight.
- **The employer rule counts what it chose.** `chooseForDocuments` carries the
  roles it has chosen or counted waiting as in-memory ledger entries through
  `checkEmployerCooldown`, so prepare does not write for three roles at one bank
  of which the autopilot could send one.

## Documents are written just in time

The design of 18 October, which the spec left as Claude's call for him to check.
Writing used to follow scoring: every role at or above the threshold got a resume
and a letter and the reviewer read hundreds, at $60 to $87 a day on the Pi (12 to
17 October). Spend now follows sends.

- The autopilot's own local gates choose (`chooseForDocuments` calls
  `loadLocalGateContext` and `localSkip`, the functions the send loop calls, in
  the same order), and `--prepare` researches and writes for those roles only. It
  may take the day's cap less what was sent today and less the roles already
  prepared and waiting, none while applying is off or the cap is used, and only
  for a profile an account owns.
- **The autopilot sends only documents written from the role's current research**
  (`freshDocuments`): notes at the current `DOCUMENT_STANDARD` (`2026-10-18`), an
  evaluation and resume stamped with the notes' digest, and, where the role earns
  a letter, a letter stamped the same (or one he edited, which is his). Anything
  else is `skipped_needs_documents`: never sent, never repaired in the loop,
  written fresh by the next prepare. A letter with no research digest, such as the
  session's through `write-cover-letters` or the role page's, cannot make a role
  fresh. Changing `DOCUMENT_STANDARD` stops everything older.
- This applies only on a host with an api-key route (`preparesJustInTime`),
  because research needs the provider's web search. A router host, or one with no
  route, sends as before; `judgementBy` does not enter into it; a worker takes the
  server's answer through the bundle (`fresh_only`).
- The resume written at score time (gpt-4.1, labelled `score`) is accepted spend:
  `land/evaluations.ts` requires a tailored resume at or above the threshold, and
  this one is never sent. A host that prepares writes no letter at score time.
- A role that ends prepare without approved documents is out until tomorrow
  (`prepare-attempts.json`), and a fresh, approved role the send loop's own
  document rules refuse is rewritten at most once a day.
- **Throughput is the ceiling's, not the cap's.** By its own estimates a role
  costs about $1.80 before any revision (facts 0.60, notes 0.30, resume 0.50,
  letter 0.40; the answer adds 0.15), so $5 prepared two or three roles a day and
  $10 prepares about five; a cap of 8 will not bind. On the first day every
  candidate is `skipped_needs_documents`, and the morning sentence says so
  (`night-summary.ts` also names `skipped_same_employer` and
  `skipped_held_for_person`). Say which limit was binding before offering to move
  either.

## The ceiling

The key prepares each role's research, resume and letter, unattended in every
cycle, on `SEEKER_WRITER_MODEL` (gpt-5.5) with the provider's web search; his
Claude Code session keeps the scoring (`judgementBy`). Applications keep flowing
when his laptop is off.

**One host total, $10 a Sydney day (Danny, 22 October 2026).** It was $5 for each
profile, so on a host with four accounts the operator's key was exposed to $20 a
day while the page said $5. `dailyWritingBudgetUsd` (0 to 100; 0 is a real
ceiling) keeps its name and now means the host's total across every profile's
research and writing; any profile may use all of it. The repository default is 5
and the deploy order (below) sets the Pi's to 10. It is a stop, not a warning
(`pipeline/src/spend.ts`, mirrored for the page in
`server/src/writing-budget.ts`):

- It counts `ai-usage.jsonl` lines labelled `research` or `write`
  (`CEILING_STEPS`) of every profile for the local (Sydney) day, priced at tokens
  times `BUILT_IN_PRICES` plus $0.01 a web search. Prices match the exact model id
  or a dated snapshot of it (`gpt-5-pro` is not `gpt-5`); a call that cannot be
  priced counts $0.50 (`UNPRICED_CALL_USD`), never nothing, so pointing the writer
  at an unknown model is no way round it; the built-in router counts nothing, and
  a router attempt reserves $0.
- **A call is counted before it is sent.** `claimCall` asks the ceiling and
  appends a reservation line (its `call` id and `reserved_usd`, the most it may
  cost) in one step under a host-wide lock (`sync/.writing-ceiling.lock`, never
  synced); the answer's line settles it. An HTTP error settles at nothing; a
  timeout, a dropped connection or a reply that will not parse stays at its
  maximum. An outage can therefore end the day early; that is the safe direction.
  A failed append throws for a ceiling call (the claim is refused, or the run
  stops); calls outside the ceiling keep "warn once", because a full disk must not
  stop the mail labeller. Asking can wait up to 45 seconds for the lock.
- **A usage record that exists and will not parse stops the work**, as the ledger
  does, for any profile on the host: not readable is not "nothing spent". Only a
  last line cut off with no newline is tolerated (the mail labeller appends
  without a lock). The profile whose run it is gets the file, the line and how it
  starts; another account's fault is named to that account only as "another
  account's record could not be read", and the detail goes to
  `sync/usage-record-faults.log`, which no route serves and no sync carries.
- The button and the autopilot's prepare share it, and the server restates it as
  a blocker before spawning. The ceiling uses the built-in prices even where
  `config/usage-prices.json` prices the display, and the page says when they
  differ (`prices-drift.test.ts` holds the two copies equal).
- Outside it: scoring (`score`), the reviewer's own calls (`review`) and the mail
  labeller. Inside it: every resume, letter or answer prepare writes, a
  review-driven rewrite, and the button's score of an estimate role (its first
  resume is writing). **Nothing is filed under `research` or `write` except by a
  caller that asked `allows` first.** A review that returns no verdict is recorded
  against the documents' digest for the day, so the next cycle does not pay for it
  again.
- **`write_letters` is gone from `RUNNABLE`** (22 October 2026, final review A).
  Whole-profile letter runs from `tailor`, `after_gathering` and `everything`
  wrote a letter at 60 or more for every role with no research behind it, which
  the autopilot of a host that prepares never sends, under the day's ceiling. The
  sequences only render now, the MCP `seeker_run_step` list reads `RUNNABLE` and
  so lost it too, and the role page's own one-letter write is a separate route
  offered only where Make my application cannot run.

## Research

`research/employer-facts.ts` asks the provider's web search, in prose (JSON mode
is refused beside the tool), what the employer has been doing; the answer's
`url_citation` annotations are the only sources, and a URL the model typed is a
claim. A second call with no tool sets the facts out as JSON. Then Seeker reads
each quote on its page through the guarded fetch (`verifyQuote`: robots.txt first,
every redirect hop checked, private addresses refused, the address resolved once
and pinned) and drops by name what it cannot find. A fact is kept only with its
page and the exact words on it, for 30 days per employer
(`employer-facts/<key>.json`). An agency, "Private Advertiser" and an ad placed
for an unnamed client have no employer to research, and their letter is argued
from the ad alone.

**A fact is kept only from a page that is the employer's.** Without it a quote
found on a namesake's press release, or on a news story about a different company
of the same name, could become a fact about this employer, and the 30-day cache
would hand it to every role at any company sharing the key. The rule is one
function, `pageAboutEmployer` in `research-company.ts`, shared with the linked
site the older code reads:

- A host qualifies when the label it is registered under (the one before its
  public suffix: `westpac` of `westpac.com.au`, so `westpac.com.au.evil.com` is
  evil.com's) **equals** the name's words joined (with or without hyphens:
  `insigniafinancial`, `acme-software`), its distinctive words joined when there
  are two or more, its acronym of three letters or more (`nab` for National
  Australia Bank, `boq` for Bank of Queensland, with the small words in or out),
  or its first distinctive word when that is not a place or a common word.
  `queensland.com` is not Bank of Queensland's, nor `bank.com.au` National
  Australia Bank's; `xero.com`, `careers.xero.com`, `recordpoint.com`,
  `westpac.com.au` and `nab.com.au` are. A name of only generic words names no
  host. Until 22 October every distinctive word was a label, and a substring of
  the host qualified, so `atlassian.com` was Atlas's and `xerox.com` Xero's.
- A job board, an ATS, a social site, a link shortener and a shared platform
  (wordpress, medium, github, blogspot, substack, gmail, outlook) never qualify,
  by name or by being printed in the ad.
- A host the ad prints qualifies only when the sentence it stands in says "our
  website", "our site" or "visit us at" and mentions no client ("Visit our
  client's website at ..." is a recruiter's). Until 22 October any line with a
  pronoun and "visit" or "learn more" qualified.
- **Accepted residual: a host is matched to the name, not to what the site is.**
  An acronym of three letters or more, or a first distinctive word, that another
  organisation also owns qualifies: `bom.gov.au` (the Bureau of Meteorology) is
  true for "Bank of Melbourne", `abc.net.au` for "Alpha Beta Capital" and
  `ato.gov.au` for "Alpha Tau Operations". A host the ad prints qualifies on its
  own "our site" sentence, which can be a press line ("coverage on our site at
  afr.com"). The acronym rule was asked for, and a quote must still be found on
  the page it is cited from, so a namesake's page cannot supply words it does not
  hold; but nothing mechanical rejects a true quote from a namesake, each fact
  keeps its page, and he sees it in `Research notes.md`.
- It is asked again of the page a redirect ends on, for a cited page
  (`employer-facts.ts`) and for the employer's homepage (`readEmployerSite`, which
  also asks the landed origin's robots.txt, only when the landed origin differs:
  a redirect within one origin to a path robots.txt disallows is not re-checked),
  and again of cached facts.

`research/role-notes.ts` turns the facts into one application's notes
(`research-notes/<id>.json`, through `land/research-notes.ts`, with a digest over
the content): an angle, the blocks to lead with by id, the gaps and the interview
preparation. The door refuses an angle in the first person, naming him or
addressing "you", or carrying a figure that no cited quote or the advertised title
carries, and checks every fact against the verified store of the company of the
role the notes name (its evaluation, else its raw ad), never the draft's own
company field.

**Nothing in research is a fact about him, and no model-written sentence about the
role or about him reaches a writer or the reviewer.** The writer and the reviewer
are handed `WriterResearch` (`research/for-writers.ts`): the digest, whether the
employer is researchable, the cited facts as `{id, quote, url}` and the lead
block ids, nothing else. It is a branded type, so a `RoleResearchNotes` is not
assignable to it and the only way to make one is `forWriters(notes)`. The angle,
the fact claims, the summary, the gaps and the interview preparation are for him.
`Research notes.md` keeps the angle under its heading, labelled "the research
model's suggestion, for you to weigh; it was not given to the writer of your
resume or letter". A fact whose quote states a figure is dropped whole from what
a writer sees, so the quote a letter embeds is still the notes' quote. A prompt
that asked for "the angle" would hand a model's thesis about the applicant to the
letter as its argument, which is what this prevents.

## The letter and the resume (standard `2026-10-18`)

- A letter makes one argument about the employer's situation, puts two or three
  pieces of evidence under it, and closes on something the employer has done: a
  cited fact named as `close_fact_id`, which the last paragraph must anchor in two
  distinctive words of its quote, or `close_fact_id` is null and the close names
  the part of the work the evidence connects to and says nothing about the
  employer. Then his recorded motivation line if he has one, then the closing
  sentences. A fact id typed into a paragraph, greeting or sign-off is refused,
  the shapes still name no candidate, and no letter states a gap. `fact_ids`,
  `close_fact_id`, `employer_facts`, `research_digest` and `standard` are absent
  from a letter written without research.
- **No employer figure enters a letter** (22 October 2026, final review B round
  3, which stopped an arms race: two rounds of classifying whose figure a sentence
  carries made precision and recall worse together, 148 of the 199 workstation
  letters refused against main's 4). Instead of deciding whose figure it is:
  1. The writer and the reviewer are handed only research quotes with no figure
     in them.
  2. Every figure in a letter (digits, magnitudes, number words normalised so
     "15 million" is not "15"; `%`, `$` and `x` kept as a class), greeting and
     sign-off included, must be in the record: the Role line, period, dated lines
     (cut to their dates) and verified sentences of the blocks; the education
     lines; the recorded availability and work rights; or the advertised title.
     Never the stack, cautions, blockquotes, Open Questions or form answers. The
     digits inside a name (EC2, COMP3900) are checked against the whole USER.md,
     as on main.
  3. A sentence containing the employer's name (`namesEmployer`: the ledger key,
     with a trailing Group or Holdings dropped, "Australia" kept on a one-word
     key, and a capitalised acronym as written: TAL, EY; since round 4 also a
     capitals name with a digit (O3), the initialism of its capitalised words
     (NAB, ABC, RBA), and a one-word key or first distinctive word as the name
     writes it (PwC, Westpac, nib, never "standards" in lower case), unless his
     record uses that word: AWS) carries no figure except the title's. A brand
     the name does not hold (CommBank) is the reviewer's.
  4. A length of time, a claim to have led or managed people, and a level word
     stand only where a block's Role, dated or verified lines state them
     (`land/document-quality.ts`). Round 4: a duration also stands when no longer
     than the shortest dated range of the cited blocks, or of a cited block the
     sentence names, in whole months ("two months" for Harbourline Tax's 1 June to 5
     August 2026, never "three"), and the count it states is no unrecorded figure
     (the follow-up below); a length or range of study when no longer than
     the degree's and the words say study ("a three-year degree"). "a year of",
     "half a year", "the past few years", "from 2022 onwards", "starting in 2022"
     and "2022-26" are read, after no-break spaces and hyphens are folded. A
     level word is a title only before a role noun or after "as" ("lead time",
     "principal component" and "chief among" pass), never in the greeting or
     after "to the". The employer's name is taken out first, and the advertised
     title only where it names the role applied for ("the [title] role",
     "applying for the [title]"); the ad's words excuse a claim only when the
     sentence attributes them ("the ad asks for", "you ask for"), never "at
     least", "a minimum of" or "in the role of", and "your" excuses only a range
     of years in its clause.
  5. Brackets of every kind, placeholders and a pasted resume heading are refused;
     the fresh-summary check accepts a heading with punctuation and any of
     SUMMARY, PROFILE, PROFESSIONAL SUMMARY, CAREER SUMMARY, ABOUT ME, OVERVIEW,
     OBJECTIVE, PERSONAL STATEMENT and the text before the first heading.
  `validate` runs the same checks over stored letters, graded by freshness
  (`research/fresh.ts`): a finding is an error on a letter the autopilot would
  send and a warning on an old-style one it never would. A letter counts as his
  own, and so is not held to the generated one's standard, only when his edit
  replaced its paragraphs (`replacedParagraphs`), not when he changed the greeting
  or the date, not when the paragraphs it holds are ones the letter has since
  replaced (the letter door keeps their digests in `generated_history` on every
  rewrite, round 4), and not when the Save was stamped before the letter's current
  generation (its `updated_at` earlier than the letter's `generated_at`, the
  follow-up below). The send, the renderer and the dashboard print an edit's
  paragraphs only when they are his.
- **The model reviewer** (`apply/auto-review.ts`, the last step of prepare) is told
  to read every figure, length of time, claim to have led people and level word in
  both documents against the blocks they cite, as the record words them, and to
  flag each that does not belong to the claim it is used for ("a mark of 80 in a
  course is never 80 workflows"). The landing checks only that a figure appears
  somewhere in the record; whether it belongs to the claim is the reviewer's.
- **Packs from "Make my application" have no reviewer**, because he is the
  reviewer: he reads each pack and sends it himself.
- **The accepted residual, stated plainly:** an invented figure, duration or title
  that happens to appear somewhere in USER.md passes the door, as it did on main,
  and is the reviewer's to catch; on a pack it is his. A figure the record holds
  on a noun it does not count ("80 Zapier workflows"), an employer named by a
  pronoun, what a recorded duration measured, a quantity with no figure ("halved")
  and "coordinated" or "coached" five engineers are all left to the reviewer by
  design.
- **Measured when it landed** (workstation letters, the staged exemplars, the
  router's templates): letters refused main 4 for figures and durations, 148
  before the round and 80 after, of which 73 main's own door already refuses and
  61 only for "three months" at Harbourline Tax; 9 of the 22 staged exemplars fail
  `--check` before and after, all on "three years"; 596 of 784 router-template
  letters were refused before and none after, with an invented-figure control
  still refused; 211 of 211 reviewers' probes refused and 14 controls passed. The
  ten departures from the ruling's letter that the round recorded, and round 4's
  nine, are copied under "The departures the letter door's rounds recorded"
  below. Round 4 measured 79 of the 199 refused (80 before; the "three months"
  letters stay refused), the same 9 of 22 exemplars, none of the 784 router
  letters, and every bypass the round 3 re-review found refused.
- A resume's summary is written for the role, and every clause rests on a cited
  block, the education lines, availability or work rights, or a recorded summary,
  checked sentence by sentence (`summaryProblems`). A figure of years stands only
  where a recorded summary or a cited paid role states that duration, so "four
  years of commercial experience", which USER.md forbids in so many words, cannot
  be written. `refresh-sections` leaves a summary alone when the evaluation
  carries a `research_digest`. Line 2 is a title he has held (a software reader)
  or his `Resume headline, general:` line, never the ad's title once one is
  recorded. Skills are two or three plain lines.
- **Page one follows the page plans in `role-families.ts`**: which kinds of paid
  role stay on, how many projects (five to eight, chosen around the letter's
  argument, on the four two-page families; one or two on `client` and
  `operations`) and whether LEADERSHIP appears. A software resume lists only
  technology paid roles and the most recent paid role of any kind, and no
  LEADERSHIP unless the title names a programme; a graduate programme or
  internship keeps every paid role (`PROGRAMME_GUIDANCE`). His example resume for
  the reader is the standard the writer matches, and the data plan defers to it
  for an older role outside the field. The spec had page one read from his
  examples "rather than a rule written here"; the plans are counts and kinds and
  name nobody, which is the rule for that module.

## The departures the letter door's rounds recorded

Each round of the final review's letter work did something its ruling did not
say, and recorded it for the controller to ratify or strike. The reports that hold
them are in the build ledger (`.superpowers/sdd/`), which is gitignored and kept
beside the worktree, so they are copied here: this is the record on any checkout.

### Round 3: ten departures

The ruling accepted all ten "pending the re-review's judgement". What became of
each is on its line.

1. **Education lines and the recorded availability and work rights are figure
   sources** (round 2's ratified departure, kept). The ruling named block content
   only; 24 of the 199 letters cite the average or a course mark (a mark and
   grade beside a course name). Stands.
2. **A stack tool's version, named with its tool, is taken out before figures are
   read** ("Next.js 16", "React 18", "Python 3"); stack numbers are not in the
   pool, so "I shipped 18 features" is refused. 23 of the 199 letters write
   "Next.js 16" or "Python 3". Stands.
3. **The digits inside a name are checked against the whole USER.md**, as main
   did (EC2, COMP3900), and against the title alone in a sentence naming the
   employer. Stands.
4. **A level word stands where a Role line or a VERIFIED sentence holds it**: his
   society titles ("Vice President (...)") are recorded in a VERIFIED
   line, not a Role line; "lead" counts only as a title and "head" only as "head
   of". Stands; round 4 changed what reads as a level word (departure 6 of round
   4), not where one may stand.
5. **The employer's name and the advertised title (and its parts of two words or
   more) are taken out before durations, teams and levels are read**, and "your"
   in a claim's clause with no "I" excuses it like the ad's own words ("inside
   your June 2024 to June 2026 window"). Revised in round 4: the title is taken
   out only where it names the role applied for, and "your" excuses only a range
   of years in its clause.
6. **Name matching goes a step past the bare `companyKey`**: the trailing
   Group/Holdings strip, the "Australia" word kept on a one-word key, capitalised
   acronyms as written (place acronyms such as NSW excluded unless the name is
   nothing else). Revised in round 4: initialisms, one-word keys and first
   distinctive words are read as the name writes them.
7. **Facts are dropped whole, not cut to their figure-free sentences**, so the
   embedded quote still equals the notes' quote. Stands.
8. **Form answers read claims against every block**, as letters do; round 2
   allowed them none. An answer is his line and one quote sentence, each verbatim,
   so only his own line could carry one. Stands.
9. **At send, his own edit of the greeting or sign-off is read for durations, team
   claims and level words**, not only for slots as in round 2 (`documentFaults`
   merges his edit, because that is what prints). This widens what the autopilot
   refuses in text he typed; `validate` still treats it as a warning. **Open:** the
   round 3 re-review recommended striking it (read only the generated greeting and
   sign-off for claims at send), the round 4 ruling did not take it up, and
   `documentFaults` (`apply/autopilot.ts`) still reads his typed greeting and
   sign-off for claims; round 4 only stopped reading the greeting for level words.
10. **`stage-exemplars --check` reads an exemplar letter's figures with the letter
    door's rule** (main's digit check stays for resumes). Stands.

### Round 4: nine departures

The ruling ratified the first seven. The last two are recorded in the round's
report without a ruling.

1. **The dated-range bound is the shortest cited range, or a named cited block's.**
   Read as "any cited block", the rule passed the "three months" the B3 ruling
   keeps refused: nearly every letter cites Harbourline Tax beside a longer block
   (`citeMostRecentPaidRole`), and measured that way the 199 dropped to 33 refused
   with 61 "three months" letters passing. With the shortest-or-named bound: 79,
   the 61 still refused. One honest consequence: a letter that cites no
   Harbourline Tax, every cited range being three months or more, now passes "three
   months", whose truth is the reviewer's.
2. **"you" and "your ad" are the ad's voice.** The ruling lists "the
   ad/advertisement/role description asks/requires/mentions/lists/says". Every
   requirement the 199 letters quote is written "You ask for ...", "You require
   ...", "You are looking for ...", "Your ad says ..."; without "you", five honest
   attributions newly failed. Attribution after the claim ("the two years ... you
   ask for") is not read.
3. **Title frames include "this" and "your" before the title, and "application
   for" and "considered for".** Without "considered for", 21 of the 784 router
   letters were refused (the router's fixed template says "I would like to be
   considered for {role_title} at {company}").
4. **"Case-insensitive" for the new name forms is read as the name's own cases.** A
   single word is matched as the name writes it, capitalised, or in capitals,
   never in lower case unless the name writes it so; an initialism only in
   capitals. Fully case-insensitive, "standards", "origin", "reserve" and "to"
   (Tech One's TO) name the employer.
5. **A short form his record uses as a word does not name the employer** (the
   ratified round 2 departure, applied to the round 4 forms only). "On AWS
   specifically, as a Software Engineer at Harbourline Tax ..." (Amazon Web Services) was
   newly refused for his dates beside "AWS", which is on his Harbourline Tax stack line.
   The capitals a name is written in, and the name itself, still name the
   employer whatever his record says.
6. **Level words are two kinds.** Words that are titles by themselves (director,
   vp, vice president, head of, chief ... officer, team lead/leader) are refused
   anywhere except about the reader; the modifiers (senior, lead, principal,
   chief, head) are refused before a role noun or after "as". "I was a director
   at Harbourline Tax" passes, because the record holds Director (a local Rotary club): which
   organisation a sentence gives a recorded title is the reviewer's.
7. **What prints follows the same reading.** With history alone, a dashboard Save
   of v1 over a rewritten v2 reads as not his, so freshness and the send check
   judge v2, while the send would still type v1 into the form. The send
   (`apply/letter-text.ts`), the renderer (`mergeLetter`) and the dashboard merge
   now take an edit's paragraphs only when they are his; a greeting or sign-off he
   typed always applies.
8. **Education backs study by the words after the unit and by a study word before
   a range.** "three years of commercial experience alongside my degree" names
   study only after the claim, and stays refused. (No ruling named it.)
9. **The fold runs before every check of `letterDocumentProblems`**, not only the
   claims, and findings quote the folded text. (No ruling named it.)

### The follow-up (22 October 2026): stale edits, and a licensed length's count

Two rulings after round 4, built on `generated_at` and `updated_at`, the stamps a
letter and an edit already carry.

- **A Save made before the letter's current generation is not his for it.** An
  entry's `updated_at` earlier than the letter's `generated_at` was made over an
  older letter, so its paragraphs are not his, whether or not the letter kept a
  history of what it replaced. It closes the letters rewritten before
  `generated_history` existed, which the digest rule cannot see, and it applies
  where round 4 decided "his paragraphs": freshness (`editedLetters`), the send,
  the renderer, the dashboard merge and `validate`, in the pipeline and the
  server's mirror (`savedBeforeLetter` and `replacedParagraphs`, drift-tested
  over the same files). A greeting or sign-off he typed stays his whatever its
  age. An edit with no `updated_at`, a stamp that is not a date, or a letter with
  no `generated_at` keeps round 4's reading; the same instant is his. The letter
  stamp is `generated_at`: no letter carries `written_at`, which is the research
  notes' and the form answers' field.
  - *Residual:* the dashboard sends every field of the merged letter, so a Save
    after a rewrite holds the current paragraphs. A save through the API that
    names a greeting alone merges into the entry and refreshes its `updated_at`,
    which makes older paragraphs it still holds look current again where no
    history recorded them. Only a hand-written client can do that.
  - *Note:* a carried letter keeps the original letter's `generated_at` and an
    edit stays on the old id, so an edit made on the new id is always later than
    the stamp and is judged by the history alone, as in round 4.
  - *Residual:* a rewrite by a route that ignores his edits (the skill's
    `write-cover-letters`, say) now leaves his typed paragraphs in the file but
    prints the new letter's, where round 4 would have kept printing his. The
    pipeline's own rewrites leave a letter whose paragraphs he replaced alone
    (`editedLetters`).
- **A length of time the dated ranges license licenses its count.** "I spent nine
  months building Minishift" passes when Minishift's cited range covers nine
  months: the figure rule asks the claim rule's own predicate
  (`datedRangeLicenses`, one line both read), takes the licensed length out of
  that sentence (`datedDurations`) before it reads the rest, and so still reads a
  second figure beside it ("nine months ... with nine engineers" is refused). A
  sentence naming the employer is not excused, because it carries no figure but
  the title's. The door, the rewrite check (`letterNumberFault`) and `validate`
  hand the figure rule the letter's citations; a form answer and an exemplar cite
  nothing, so nothing is licensed there. The autopilot's send check does not run
  the figure rule. A length of study is not licensed by this rule: the claim
  rule's study allowance stays the claim rule's, and the figure rule still needs
  the count in the record.

## Exemplars and motivation lines

`profiles/` is his. The exemplars installed before this (from his 7 to 10 October
applications) were the old style, one still naming JobAutoApp.
`stage-exemplars.ts` makes his 13 to 15 October applications safe to use as the
writer's standard: the employer's name, the advertised title and a sentence
carrying something the employer said about itself become slots, a left-off block
is removed rather than slotted, nothing is rewritten. `--check` re-reads a
directory with the pipeline's own readers (a letter's figures with the letter
door's rule), is authoritative on the Pi against the Pi's USER.md (the
workstation's copy was seven weeks behind), and fails on an empty leave-off set;
it refuses an `--out` inside `profiles/`. An employer sentence with no name or
figure cannot be found mechanically, so he names it with `--slot "<phrase>"`.

`motivation-draft.ts` proposes `- Motivation, for <family> roles:` lines from
sentences in letters he sent: each line is one source sentence with words deleted
in order, never a negator or a contrast word, keeping 0.6 of its content words,
and is worded "from letters he sent", never "he wrote", because those letters were
drafted with Claude and he approved and sent them.

Neither writes under `profiles/`. **He installs them on the Pi**: replace
`profiles/danny/exemplars/` after `--check` there, add the lines inside
`## Operator Profile` and run `readiness`. Never `--push-profiles`, which would
replace the Pi's USER.md with the workstation's.

## "Make my application"

One button on a role's page (`POST /api/jobs/:id/application`) runs
`make-application.ts` for that role under the model-run lock: a score if no model
has scored it, then research, the resume and the letter (`--prepare --for-person`,
with no reviewer, because he is the reviewer), the form's answers, the PDFs and the
pack.

- **Which roles.** One a model scored at or above the tailoring and letter
  thresholds, or one with no model score that the run scores first; never one the
  ledger already records (by id, and by employer and role), one the ad reserves,
  or one whose evaluation cites nothing. The page says why not before
  a model is spent, as a code (`already_sent`, `budget_spent`,
  `scoring_left_to_session` among those in `server/src/application-pack.ts`), and
  the pipeline refuses each again, exit 3 with `make-application:` and the reason
  (`budget_spent` is exit 1). Pressing it again replaces the pack
  (`{ "again": true }`).
- **Scoring follows `judgementRoute`**, as every judgement step does
  (`pipeline/src/judgement-route.ts`; the server's `judgement-route.ts` is a mirror
  held to it by test, so the page says first what the run will do). With
  `judgementBy: claude-code` and the session on duty, an unscored role waits for
  the session's next sitting (`scoring_left_to_session`); the session quiet past
  `judgementFallbackMinutes`, the key scores that one role inside the ceiling. A
  role named by id is never narrowed by the fallback's field gate. It read
  `judgementBy` alone until 22 October, which left a pasted role waiting for a
  sitting nothing would hold. A role a person pasted is also first on the work
  list until a model scores it, whatever the pre-filter said (it passes a paste by
  its source and marks the verdict `pasted`; a paste made after it ran is found
  among the raw ads the queue does not know, at most 500 a call), and its estimate
  is revisited whatever its age: so a sitting sees it, once the pre-filter has run.
  `work-list.ts` returns nothing while a profile has no `queue.json`, so a paste
  into a profile the pre-filter has never run for is not listed until it does
  (a pasted role is never sent, so the cost is a paste that waits, not an
  application).
- **The pack** is `applications/<id>/`: `JD.txt`, `Research notes.md`, the resume
  `.txt` and `.pdf`, the letter `.json` and `.pdf`, and `Application answers.md`,
  with `pack.json` written last. The letter PDF is optional because the Pi has no
  TeX; the vault pull renders it. Nothing old-style is packed: freshness is checked
  after preparing and again before packing. A Greenhouse or Lever form is read
  through `buildPlan` with no browser, a SEEK form read in the last fortnight (any
  plan on disk under 14 days old) is used as it is, and otherwise the answers file
  is his recorded answer sheet. Ashby's and Workable's forms cannot be read in
  advance (Ashby's API is robots-disallowed), so they get the answer sheet and are
  filled in his own window by the desktop app's live fill, which clicks no submit
  control.
- **It never drafts a motivation answer.** The answers file puts his recorded line
  beside such a question and nothing more.
- **It sends nothing and it holds the role.** `pending.json` (naming the employer
  and the role) from the moment anything is spent and `pack.json` after: the held
  list reads both (`pipeline/src/apply/held.ts`, mirrored in
  `server/src/held.ts` and drift-tested). A mark or pack holds its own listing and
  every other listing of the same role by the ledger's employer-and-role key; the
  pack counts against its employer for `employerCooldownDays`; the worker bundle
  leaves it out; the authorise endpoint refuses a policy authorisation of it. A
  closed ad ends no hold (above). His status stops the role at the `status` gate,
  and a pack he archived still holds its other listings: "not this one" is not
  "send a repost of it". "I sent it" on the hand-over list writes the ledger entry
  every duplicate check reads, and a role with a pack is listed there as made for
  him whatever its board. A pack or mark that will not read holds its own role and
  employer, is named, and stops nothing else.
- **A pasted ad becomes a role.** The launchpad's form posts to
  `POST /api/applications/from-ad` a link or the ad's text. `ingest-url` writes it
  with `source: "pasted"`: pasted text always, and a link when the server passes
  `--pasted`, which the paste form always does, with the link kept in `url`. That
  is what makes the `pasted` gate, liveness's skip and the closed-ad recheck's
  skip apply by construction; until 22 October a link was written as `employer`,
  and liveness could have opened it on the Pi, where the name may resolve
  somewhere else tomorrow. The command line without `--pasted` (special requests)
  keeps `employer`. **The server fetches nothing itself.** `ingest-url` reads a
  link through the guard every page nobody chose goes through (robots.txt first,
  read again after a redirect; every hop resolved and checked; private, loopback
  and IPv6 reserved ranges refused); a SEEK link is refused before any request; a
  page the guard will not read is answered with a request to paste the text. A
  link pasted with text is recorded unfetched, held to the guard's refusals. The
  ad is written atomically. A refusal shows the ingest's own sentence or none;
  what a crashed child printed stays in the server's log. With the session on duty
  the paste starts no run (the server answers `started: false`, `waiting`), and
  the page says the role waits for a sitting. One ad is taken at a time per
  profile, and the route is rate limited.
- It is one model-spending run per profile (`make_application:<id>` counts in
  `usesModel`: 409 `model_busy`, or 503 with `Retry-After` when another process
  holds the lock). Like the role page's letter button it is not a `RUNNABLE`
  entry: the id comes from the route, passes `isSafeJobId` and is its own argv
  entry. The page names the last `step:` the run printed and claims no earlier
  step done. The hand process it replaces is `docs/external-jd-workflow.md`.

## The vault pull

The Pi cannot write to the vault on his Windows machine.
`scripts/pull-applications.mjs` (`npm run pull-applications`, on the workstation)
reads `GET /api/applications` with his personal access token (`SEEKER_TOKEN`, sent
only as a bearer header, never printed or stored) and writes each pack into
`Applications/<Company>/`, or `Applications/<Company>/<Role>/` when that folder is
taken. It is taken when it already holds another job's pack per the record, and
(22 October, final review D, M5) when it is a folder of his own that the record
has no pack in: a folder he made by hand for an earlier application, perhaps for
another role at the same employer, used to take the first pack beside his files,
two roles in one folder. A pull that finds his folder makes the role folder inside
it and touches nothing of his.

It deletes nothing and **never overwrites his work**: a file the folder holds with
other bytes is his, and the pack's copy lands beside it as `<name> (Seeker
<day>)`. The one exception is a file the pull wrote and he has not touched, found
by the sha256 recorded in `Applications/.seeker-pulled.json`, which a remade
pack's version replaces (a remade pack has a new `made_at` and is pulled again).
It renders the letter PDF itself when `pdflatex` is on the path, through the
pipeline's own renderer, and says so when it is not. A **file name** that could
leave the vault or that Windows would read as something else is refused by name
and never tidied into another; a **company or role folder name** is tidied (what
Windows refuses removed, a run of dots collapsed, dots and spaces trimmed from the
ends), because it is a name and not a path. Nothing schedules it; whether it runs
on a timer is his choice.

## Deploy order, and what waits for Danny

1. Merge main into the branch again if it has moved, then deploy the server
   before any laptop.
2. Install the motivation lines and re-agree the consent (wording `2026-10-18.1`)
   **before the first prepare cycle**: a role prepared and approved without a
   written "why do you want this role" answer never gets one later.
3. Set on the Pi's `config/seeker.json`, a per-host file the deploy script
   excludes, so by hand: `tailorThreshold` 60 and `dailyWritingBudgetUsd` 10.
4. Run `distinctiveQuoteWords` over real quotes against the Pi's USER.md and
   report the anchorable rate before enabling prepare (the close is anchored in
   two distinctive words of its quote).
5. His decisions: "three months" at Harbourline Tax is recorded only as a form answer, so
   the letter door refuses it (61 of 199 workstation letters), and "three years"
   of AI-assisted development, also only a form answer, fails 9 of the 22 staged
   exemplars. Either he records them in a block (an edit that marks every artefact
   citing the block as stale) or the refusal stands. Level words about other
   people ("a senior engineer reviewing my early work") are refused too; he
   re-stages the affected exemplars or accepts it.
6. Staged for his yes, never installed: the exemplars at the worktree's
   `sync/danny/exemplars-staged/` and the motivation lines at
   `sync/danny/motivation-draft/`; re-run the exemplar check on the Pi first.
7. Done in round 4: a duration no longer than a cited block's dated range counts
   as recorded (floored: "two months" for 1 June to 5 August 2026). It is the
   shortest cited range, or a named block's, so "three months" stays refused on
   every letter that cites Harbourline Tax. The figure rule now licenses the count of a
   length the dated range licenses ("nine months" of Minishift), the follow-up
   above; a Save older than the letter's generation is not his either.

## Reversals this work made

Each is recorded where the old rule stood in `CLAUDE.md`.

- `judgementBy: claude-code` no longer means `ai-score.ts` spends nothing:
  `--prepare` runs on the key (Judgement arrives by one of three routes).
- `write_letters` was added to `RUNNABLE` on 29 September 2026 and left it on 22
  October (The dashboard can run a pipeline step).
- `research-company.ts` is no longer the writer's input (A model reads every
  document); the reviewer reads only just-in-time documents.
- Step 7 copies and does not compose, with one exception: a "why do you want this
  role" answer on a SEEK Quick Apply plan (An application form is a document about
  them).
- The autopilot reads status (above), and a letter states no employer figure (the
  letter door).
- "Make my application" follows `judgementRoute` rather than `judgementBy` alone,
  and a pasted link is stored as `pasted`.
- The vault pull no longer puts the first pack in a company folder of his own.

## Where the code is

| What | Where |
|---|---|
| Local gates (`pasted`, `status`, the employer rule) | `pipeline/src/apply/local-gates.ts`, `ledger.ts`, `held.ts` |
| The document choice and freshness | `autopilot.ts` (`chooseForDocuments`), `research/fresh.ts`, `server/src/fresh-documents.ts` |
| The ceiling | `pipeline/src/spend.ts`, `ai/usage.ts`, `ai/prices.ts`, `server/src/writing-budget.ts` |
| Research | `research/employer-facts.ts`, `research/role-notes.ts`, `research/for-writers.ts`, `research-company.ts` |
| The letter and resume doors | `land/cover-letters.ts`, `land/letter-numbers.ts`, `land/document-quality.ts`, `land/research-notes.ts` |
| The reviewer | `apply/auto-review.ts`, `ai-score.ts --prepare` |
| Make my application | `make-application.ts`, `application-pack.ts`, `server/src/application-pack.ts`, `ingest-url.ts` |
| The authorise door and the bundle | `server/src/apply.ts`, `server/src/worker-bundle.ts`, `server/src/held.ts`, `server/src/employer-cooldown.ts` |
| The vault pull | `scripts/pull-applications.mjs`, `scripts/pull-applications-plan.mjs` |
