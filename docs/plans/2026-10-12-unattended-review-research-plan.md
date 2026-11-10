# Unattended review, company research, prep documents and self-improvement

Requested by Danny on 12 October 2026: improve the prompts and accuracy of the
SEEK autopilot, decide whether a model change is needed, research each company
and use it in resumes, letters and applications, write a next-steps document
when an application succeeds, watch the mailbox for updates, run all of it on
the Pi unattended, and keep improving the process.

## What the last week showed

- **The writer invents filler; the doors catch only part of it.** Reviewing
  eleven roles by hand on 7 October took two to four rewrite rounds each. Every
  round, gpt-4.1 added claims no block records:
  - a duty copied from the ad onto Harbourline Tax ("diagnosing and resolving software
    and integration issues");
  - Excel credited to Wattle Living;
  - the ICC roster system "used by their staff";
  - "distributed systems";
  - assessment filler, trait sentences ("This role required strong..."), and
    Azure AD given a purpose.
  It also dropped strengths requested in earlier rounds, because each rewrite
  starts fresh and sees only the latest feedback.
- **Review is the gate now** (`requireReview`, commit 6896bf4). Today a person
  must approve each role with `npm run review-docs`, so the Pi cannot send while
  nobody is reviewing. That is correct, and it is why the reviewer below has to
  exist before the Pi can be left alone.
- **Supply of actuarial and CS roles on SEEK Quick Apply is small**: 7 of 238
  sendable roles on 7 October. Most such roles are graduate programmes on
  employer forms (the hand-over list), where documents matter more and only
  Danny can send.

## 1. Model choice

- **Writer:** keep a capable OpenAI model for resumes and letters
  (`SEEKER_OPENAI_MODEL`, currently gpt-4.1), but give it the complete
  paragraph plan, not only the latest feedback. That fixes lost strengths
  without a model change.
- **Reviewer:** use the strongest model available, because it is the judge.
  Recommended: a Claude model (`claude-opus-5-5`, or `claude-sonnet-5-5` for
  cost) through a new Anthropic provider in `pipeline/src/ai/client.ts`, with
  `ANTHROPIC_API_KEY` in the Pi's `.env`. A judge from a different family than
  the writer is less likely to share its blind spots. Without that key, fall
  back to the OpenAI route with a stronger model than the writer's. Record the
  reviewer in each review (`reviewed_by`), as `scored_by` does.

## 2. Automatic reviewer (`pipeline/src/auto-review.ts`)

For each sendable, unsent role at or above `minScore` whose documents have no
matching review (`apply/document-review.ts`):

1. **Build the reviewer's input:**
   - the ad;
   - the cited blocks from USER.md, verbatim;
   - the company research (section 3);
   - the resume text, and the letter exactly as `loadCoverLetter` returns it.
2. **Ask for JSON only.** The verdict is `approve` or `revise`. Each problem
   carries the sentence quoted verbatim, the reason (unrecorded claim, duty
   copied from the ad, tool attached to the wrong job, filler, missing
   strength) and the block it should rest on. Revisions come as a complete
   paragraph plan built only from block facts.
3. **Check the reviewer's output before trusting it:**
   - every quoted sentence must appear in the document, using the
     `quoteIsVerbatim` approach from `mail-text.ts`;
   - any block id it names must exist.
4. **Revise:** run `score:ai --rewrite-failing <id> --feedback "<plan>"` (the
   flag exists since 7c766d6), then review again. Stop after 3 rounds; a role
   still failing stays unreviewed and is listed for Danny.
5. **Approve:** record it through `review-docs` logic with
   `reviewer: "model:<id>"` and the reviewer's one-line note.
6. **Bound the spend:** a run cap of N roles, recorded in `ai-usage.jsonl`.

The doors still run on every rewrite. The reviewer adds a judgement; it never
lets anything past a door.

## 3. Company research (`pipeline/src/research-company.ts`)

- **Sources, in this order:**
  - the ad's own "about us" text;
  - the employer's website, when the ad links it;
  - SEEK's company profile page for the advertiser.
  Never construct a domain from a name (see "An employers.json entry is a
  finding, not a guess").
- **Output:** `sync/<slug>/research/<companyKey>.json`. Each entry is a short
  verbatim snippet with its source URL and date. A model may summarise, but
  every summary line must cite a snippet.
- **Use in writing:** the letter prompt receives the snippets, and the reviewer
  rejects any sentence about the company that no snippet supports. Facts about
  Danny still come only from USER.md. Research about the employer never becomes
  a claim about him.

## 4. Next-steps document when an application progresses

- **Trigger:** when step 9 records an `interview`, `assessment` or `offer`
  signal for a role, write `sync/<slug>/prep/<job_id>.md`. Use the format of
  the hand-written prep files in `<your-vault>/Applications/*`, containing:
  - the role and company, from the ad and research;
  - what the resume and letter said;
  - the employer's ask and logistics, quoted from the email;
  - 8-12 likely questions with STAR answers from USER.md blocks only, using
    `Interview Preparation/2026-10 Story bank` as the model;
  - five questions to ask the employer.
- **Notify:** send a push through the Pi's ntfy. Do not send email.

## 5. Mailbox cadence

Run `email-scan` inside `pi-apply-cycle.sh` (four times a day) as well as at
07:15 and 17:15, then the prep step for new signals. The To do page
(`server/src/todo.ts`) already lists replies that ask for something.

## 6. Self-improvement

Every loop can only ever stop or narrow, never invent:

- **Reviewer lessons:** `sync/<slug>/review-lessons.json` counts the reviewer's
  problem categories and their quoted sentences over 14 days. The writer
  prompt's "avoid" list includes the top recurring ones. This is a prompt
  addition, not a rule change, and it is recorded on each document as
  `review_lessons_digest`.
- **New door checks:** a category the reviewer flags often becomes a candidate
  check in `land/document-quality.ts`. A person calibrates it on every document
  on disk and adds it, as was done on 4-7 October. It is never automatic.
- **Outcome lessons** (`outcome-lessons.ts`) keep lowering scores for kinds of
  ad that never progress.
- **Weekly report** in `sync/<slug>/reports/`: sends, reviewer verdicts,
  rewrites per role, door refusals by kind, replies by kind, and what is
  binding.

## 7. On the Pi

- Add `auto-review` to `pi-apply-cycle.sh` before the autopilot, and
  `research-company` to the daily run after scoring.
- Deploy with `scripts/deploy-pi.mjs --apply --build --restart`.
- Keep `requireReview` on; with the reviewer in place the Pi can run alone.
- Pushes from the workstation already only add (6ef8f05), so the PC's nightly
  cannot overwrite the Pi's reviewed documents.

## Order

1. Reviewer with the existing OpenAI route.
2. Pi cycle integration and deploy.
3. Anthropic provider and switch the reviewer to it.
4. Company research.
5. Prep documents and email cadence.
6. Reviewer lessons and the weekly report.

Each step is independently useful, and nothing in it relaxes a guardrail.
