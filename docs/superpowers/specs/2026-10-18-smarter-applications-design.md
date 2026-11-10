# Smarter applications: fewer, researched, in Danny's own style

Written 18 October 2026 from a conversation with Danny and two read-only
investigations the same day (an audit of what the autopilot sent since 14
October, and a side-by-side comparison of his hand-made applications against
Seeker's documents). This is a design to plan from, not a plan.

## Intent

**Maximise Danny's chance of being employed.** He is the only user. He will
accept far fewer applications if each one is a real candidate, and he will
spend $4–5 a day on the AI to get there.

What he does today, every day: he opens the Jobs table, filters
(`fit:>70, location:<40|unspecified|remote, found:<7d`), opens the ad on the
board, pastes it into a Claude chat that follows the external-JD workflow
(`docs/external-jd-workflow.md`), gets a researched resume and letter saved in
`<your-vault>/Applications/<Company>/`, and sends it himself.
He calls Seeker's own documents "not representative of me", "basic", "not my
style". He wants the hand process to become a button whose output he only
checks and sends, and he wants the autopilot to keep applying to SEEK Quick
Apply on its own, "way smarter".

### The evidence this rests on

- **The autopilot sends junk.** Of 19 applications after the 16 October policy
  change, about 14 are ones a graduate in his fields would not send: three to
  one recruitment agency in 15 hours, a music-school administrator, a shipping
  administrator, hourly call-centre and field-sales work, two accountant roles
  needing an accounting degree. Five came in as family-less titles admitted on
  the software track (its allowlist holds `support|administrator|consultant|
  trainee|graduate|intern|product|tech\w*`); ten came from the `client` family
  added on 16 October; four were fits of 35–40 under the early-career
  `minScore` of 25. The automatic reviewer approved all 33 sends since 14
  October: it judges whether a document is true, not whether the job is worth
  sending to.
- **The channel that works is his.** None of about 40 in-field autopilot sends
  since 1 October progressed; every positive autopilot reply came from early
  October off-field roles. The only professional interview this month (a phone
  screen) came from a hand-made application.
- **His documents differ from Seeker's in specific ways** (six pairs compared,
  three for the same employer and three for comparable ones):
  1. *Letters argue from the company.* His make one argument about the
     company's own situation (for one employer, the CEO's line on governing
     data; for another, a platform rebuild) and fit two or three pieces of evidence under
     it, closing on something recent about the company. Seeker's writer is told
     to say nothing about the employer beyond `research-company.ts` output (ad
     boilerplate, figures removed, sometimes from another ad), uses one piece
     of evidence per paragraph, and closes with the fixed
     `CLOSE_ARGUES` sentence ("connects to… above", in 59 of 137 recent letters).
  2. *Projects are chosen around that argument* (5–8, different for each
     employer). Seeker's writer leads with the scorer's citations and uses the
     same four projects almost everywhere (some projects once in 102 resumes,
     others never).
  3. *The summary is written per role.* Seeker's is identical across software
     resumes because `refresh-resume-sections.ts` overwrites tailored ones.
  4. *Page one depends on the kind of role.* Software: only the two technical
     paid roles, no LEADERSHIP section. Finance, customer and operations: the
     other two paid roles too. Seeker lists all four paid roles everywhere and
     adds LEADERSHIP (including old volunteering and tutoring) on early-career
     roles.
  5. *Headline* is a title he has held, or his degree as "<Degree> Graduate";
     Seeker copies the ad ("Graduate FY27").
  6. *Education* shows the top grades only, with a gloss on the average; Seeker
     admits any mark of 65 or more and drops the gloss.
  7. *Skills* are two or three plain lines; Seeker writes five labelled groups.
  8. *The examples Seeker learns from* (`profiles/danny/exemplars/`) are his 7–10
     October documents: the old style, still naming JobAutoApp, one letter
     ending in an unfilled placeholder line.

## Goals

### A. The autopilot sends only real candidates

Every change here can only stop an application (the policy rule in CLAUDE.md).

1. A title in no family is not admitted on its search track unless it names
   the work of one of his four professional families. The generic words stay
   out of the track allowlist's power to admit (`search.json` is Danny's file;
   the gate belongs in `inChosenFields`).
2. The `client` family is removed from `onlyFamilies` (Danny, 18 October).
3. The early-career `minScore` rises from 25 to 60, the tailoring threshold.
4. One application per employer (agencies included) per 14 days, read from the
   ledger by employer key.
5. An ad paying by the hour or casual is skipped outside software, data,
   finance and insurance.
6. Accountant and insolvency titles are skipped, as other-discipline titles
   already are (Danny, 18 October).
7. `dailyCap` (and `perBoardDailyCap.seek`) drop from 40 to 8.

### B. Every document reads like his 14–15 October applications

Applies to documents the autopilot sends and to the button in C.

1. **Real research per role.** Before writing, a research step reads what the
   company has been doing — news, product launches, the team the role sits in,
   statements by its people — with sources, and writes research notes in the
   shape of his (`Research notes.md`): the angle for this application, the
   evidence to lead with, gaps told to him and never written into the letter,
   and interview preparation. This replaces the ad-boilerplate-only research as
   the writer's input about the employer.
2. **Letter**: one argument about the company's situation, two or three pieces
   of evidence under it, a close on something recent about the company and,
   only where he has recorded one, his motivation line for that family. The
   fixed `CLOSE_ARGUES` sentence and the "one piece of evidence per paragraph"
   instruction go.
3. **Resume**: a summary written for the role, every clause resting on a block,
   and not overwritten by `refresh-sections`; 5–8 projects chosen around the
   letter's argument; page one by kind of role (software keeps the two
   technical paid roles, drops the other two and LEADERSHIP; finance, customer
   and operations keep them); headline a title he has held or his degree as
   "<Degree> Graduate"; skills in two or three plain lines; education
   as today (marks of 65 or more; Danny, 18 October).
4. **Examples**: his 14–15 October applications replace the installed
   exemplars, sanitised as before (employer details slotted out, JobAutoApp
   removed). `profiles/` is his; he said yes on 18 October.
5. **Model and spend**: research and writing on the stronger model; scoring
   stays on the cheaper one. A daily spend ceiling of $5 per profile, read from
   `ai-usage.jsonl`, stops further model work for the day when reached (stop
   only; the day's sends continue with documents already written).

### C. "Make my application" on a role's page

One button on a role's page runs his hand process end to end: research →
resume → letter → draft form answers. The output is what his folders hold
today — `JD.txt`, `Research notes.md`, `<Name>-<Role>-<Company>.txt/.pdf`,
`<Name>-Cover-Letter-<Role>-<Company>.json/.pdf`, `Application answers.md` —
shown on the role page and saved where he keeps applications. He checks it and
sends it himself. It works for any role on the board, including hand-over roles
nothing can send.

It should also accept a pasted ad or link for a job Seeker never scraped,
because that is half of what he pastes today.

## Non-goals

- No submitter for employer boards and no automatic sending of hand-over roles.
- No change to how years-of-experience or salary questions are answered.
- No new job boards; no wider dashboard redesign beyond the button and showing
  its output.
- No more volume. Throughput is not a measure of success here.

## Anti-goals (failure even if it works)

- A more persuasive document that claims something USER.md does not hold.
  Research is about the employer only; nothing in it is ever a fact about him.
- A reason for wanting the job that he did not write (CLAUDE.md, 16 October:
  only his recorded `Motivation, for <family> roles:` lines).
- A figure or fact about the employer in a letter with no source in the
  research notes.
- Spending past the ceiling, or spending on roles the autopilot will not send.

## Constraints

- Every guardrail in CLAUDE.md stands. Every document lands through
  `land/evaluations.ts` and `land/cover-letters.ts`; nothing repairs a refused
  document; `written_by` names the instrument.
- **The letter door checks every number against USER.md**, so a sourced
  employer figure ("acquired X in 2025") is refused today. Whether research
  figures may appear, and how the door tells them apart, is a design point for
  the builder to resolve without weakening the check on his own numbers.
- **The Pi cannot write to the vault**, which lives on his Windows machine.
  The output must reach `Applications/<Company>/` some other way (a workstation
  pull, a download, or the folder living in Seeker and opened from there); the
  builder chooses.
- Research reads the open web: robots.txt, redirect checks and the private-
  address refusal that `research-company.ts` already applies still apply.
- `profiles/` is edited only by Danny.

## Left to the builder

The research mechanism (provider search tool, a search API, or fetching and
reading pages), prompt wording, how the writer is told about page one per
family, the button's progress UI, file naming details, how output reaches the
vault, and the tests.

## Settled after the builder check (Claude's calls, for Danny to check)

- **Spend today is $60–87 a day, not $4–5** (Pi `ai-usage.jsonl`, 12–17 October):
  $37–60 on the gpt-5.5 reviewer and its rewrites, $9–30 on gpt-4.1 scoring.
  The ceiling covers the new research and writing only (Danny's answer 1).
- **Documents are written just in time.** The autopilot picks its few
  candidates first and the new research-and-write step runs only for them, so
  spend follows sends. Old-style documents already on disk are not sent; a
  chosen role gets fresh documents before it goes.
- **Scoring stays on the Pi's model (gpt-4.1).** The workstation's own scoring
  is wasted spend (its pushes are held back) and is not part of this design.
- **Page one follows his own documents per family**, read from the new
  examples, rather than a rule written here: data keeps the two technical paid
  roles (a third where his data resumes have it), graduate programmes keep all
  four paid roles and may carry LEADERSHIP as his own graduate-programme
  applications do.
- **The button's output lands in `sync/` through the doors**, so the duplicate
  guards and the 14-day employer rule see it, and pressing the button takes
  that role out of the autopilot's reach: it waits for him, and "I sent it"
  records the send. A pasted ad or link becomes a scored role on the board
  through `ingest-url`.
- **Form answers come only from questions Seeker can read.** For a form it
  cannot read in advance, the output is the answer sheet the hand-over list
  already gives.
- **An employer with nothing to research** (agency, Private Advertiser) gets a
  letter argued from the ad alone, as the external-JD workflow already says.

## Danny's answers (18 October 2026)

1. **Budget:** $4–5 a day covers the new research and writing only, "but
   maximise chances of employment". Scoring and mail sit outside it. The
   ceiling in B.5 therefore counts research and writing calls, and is a stop.
   *Claude's call:* the automatic reviewer stays as the check before a send,
   but only over the few just-in-time documents, so it costs a fraction of
   today's $37–60.
2. **`client` family: drop it.** A.2 removes it from `onlyFamilies`.
3. **Accountant and insolvency titles: skip them** (A.6).
4. **Education: keep the 1 October rule** (marks of 65 or more). Not changed.
5. **Motivation lines: "write it for me and use my documents already made".**
   Claude drafts one `Motivation, for <family> roles:` line per family from
   the reasons his own sent letters give, and installs them in the Operator
   Profile at his direction, as the 16 October summaries were. The lines are
   his words taken from his documents, which is what makes them his record;
   they are listed back to him when installed.
6. **Examples: replace them** with his 14–15 October applications (B.4).
7. **"Why do you want this role" form questions: the autopilot may answer
   them on his behalf, on SEEK Quick Apply forms only** (his follow-up: "only
   for quick apply stuff"). The button's output for other forms does not
   draft them. This reverses the rule in CLAUDE.md's step 7 that a
   motivation essay is never answered, by his decision, and it is recorded
   there when built. The answer rests on his recorded motivation line for the
   role's family and the role's research, is written through a checking door
   like a letter (no claim about him beyond his blocks and his own lines), and
   carries `written_by`. Every other held-back category (legal declarations,
   criminal history, restraints, consents, self-identification, referees)
   stays held back.

*Claude's call:* the Pi's `tailorThreshold` of 25 rises to 60 with the
early-career `minScore`, so no resume is written for a role the autopilot will
not send.
