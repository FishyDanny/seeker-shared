# Waiting for your answer: design (29 October 2026, approved 30 October)

Danny, 29 October 2026: "hold them and email me at end of day then I will give
you an answer but you should give a draft first and then I will approve or
disapprove." He approved this design on 30 October ("Ok to build").

State on 30 October: the Pi's USER.md records a Motivation line for all six
families the policy sends (software, data, insurance, finance, client,
operations), `Security clearance` and the SQL years line, and the why-this-role
allowlist reads "interested to work for". So today the list would hold only
facts not yet recorded and questions with no rule. The motivation kind is
built for a family added later; its drafts writer (below) is deferred until
then, and until it exists such an item shows an empty box and says a draft can
be asked for from Claude, which drafts from his sent letters with
`motivation-draft.ts`.

## The problem, measured

On 29 October prepared and approved applications were held at the form by
questions the record could not answer: "How many years' experience do you have
using SQL queries?" (two employers), "Do you hold Australian Security
Clearance?" (a third), "Why are you interested to work for [employer]?". Each held
role keeps its documents and waits seven days (the honesty memory) unless the
record changes. The Overnight tab lists these questions with no way to act on
them; To do and the 6 pm email do not mention them. Today each one reached
Danny only because a Claude session read the run log and asked him.

## What it does

One list, "Waiting for your answer", built on the server from the autopilot's
own run records. It appears on the To do page and in the 6 pm email.

- **Source.** `skipped_honesty` outcomes inside the honesty-memory window,
  whose `refusals[]` already carry `code` and `question`. The pipeline adds
  `answer_key` and `blocked_by` to an `unresolved_field` refusal
  (`apply/honesty.ts`, two fields copied from the plan field). Nothing reads
  a log.
- **Grouped by question** (normalised text), with the roles each one holds
  (count, employers), newest first.
- **Three kinds, decided by the record, never by a model:**
  1. *A fact to record*: `blocked_by: answer_unanswered` with an answer key the
     bank reads from a USER.md label. To do shows the question, an answer box
     and Approve. **No draft**: a fact about him that he did not state would be
     an invented one.
  2. *A reason for wanting this kind of role*: the policy's `onlyFamilies`
     names a family that has no `Motivation, for <family> roles:` line. To do
     shows a draft when one is on file, editable, with Approve.
     Drafts come from his sent letters (`motivation-draft.ts`, deletion only,
     checked) and are proposals until he approves them.
  3. *No rule yet*: `no_matching_answer` (or no key). Listed with its count,
     marked "Seeker has no rule for this question yet". These go to whoever
     maintains the rules; he is not asked to do anything.
  Years-gate and level refusals (`years_gate_beyond_record`,
  `role_years_under_one`, `seniority_overstatement`) are targeting, not
  questions, and are left off.

## Approving

- **On the dashboard, never by email.** The email lists and links; the
  dashboard approves. An emailed "yes" can be forged by anyone who knows his
  address; a dashboard click is his signed-in session. This keeps the digest's
  standing rules: nothing composed, no action reachable from it, one link.
- `POST /api/todo/answers` with `{ question_key, value }`. It writes **only an
  item the list currently offers** (as "I sent it" may mark only a role the
  hand-over list offers), so the route cannot write arbitrary lines. It calls
  `setOperatorEntry`, which already appends a new bullet inside the Operator
  Profile and refuses any change outside it. The line is
  `- <the bank's USER.md label>: **<value>** Supplied by <name> on <date>,
  answering "<question>".`, matching the existing lines. A motivation line is
  `- Motivation, for <family> roles: <text>`.
- An empty value is refused, as the settings editor already refuses one.
- Rejecting a draft records nothing: the item stays until a line is written.
- Writing USER.md changes the honesty-memory digest, so every held form is
  read again at the next cycle. Nothing else is triggered.

## The 6 pm email

A section after the To do items: each waiting question with its count, in one
line, and the dashboard link. Missing motivation lines and recorded facts come
first, then the "no rule yet" count as one line. Quotes are the form's own
words. It still goes out daily.

## What it will not do

- No answer is composed for a fact. No answer is applied without his click.
- Never-answered categories (criminal history, declarations, consents,
  referees, self-identification) are never offered as items: `operator_only`
  refusals are listed under "only you can answer this, on the form itself".
- No exact-question answer store: deferred until a week of data shows how
  often "no rule yet" binds after today's fixes.

## Build

1. Pipeline: `answer_key`, `blocked_by` on `unresolved_field` refusals; tests.
2. Server: `server/src/awaiting-answers.ts` (list builder, pure, tested on
   recorded run reports), `todo.ts` includes it, `POST /api/todo/answers`
   (validated against the current list, `resolveDirs`, rate limited like the
   other writes), the digest section.
3. Dashboard: a To do section with an answer box and Approve per item, a
   draft prefilled where one exists. Design kit components only.
4. CLAUDE.md: a short section under "An application form is a document about
   them".
