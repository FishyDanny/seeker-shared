# Getting started with Seeker

Somebody has sent you a link to this. This page takes you from that to having
scored roles and a tailored resume on your dashboard.

It should take about an hour, and almost all of that is one step — writing down
your own work history. Everything else is a few minutes.

---

## First, three things you should know

**This is not a website. It is a computer in Danny's house.** It may have a
proper web address in front of it, which makes it look like any other site; it is
still a Raspberry Pi on a shelf. Your job history lives on that disk and nowhere
else, which is the point, and it also means the machine being off is the same as
the service being down.

If the page does not load at all, either that address is not the current one or
you are meant to be on his network — ask him rather than assuming it is broken.

**He administers it, and he can read what is on it.** Not through the dashboard —
your profile is private to your account there, and an administrator is not
granted anybody else's profile — but he has a shell on the machine, and your
files are on its disk. This is the honest position and it is better said now than
worked out later. If you would not be comfortable with a friend being able to
read your employment history, this is the wrong tool for you and that is a
completely reasonable place to stop.

**If somebody opens your dashboard as you, you will see it afterwards.** An
administrator can view the dashboard as you see it, to work out why something is
not working. It is read-only, it puts a banner on their screen, and every visit
appears on your own Setup page under *who has opened your profile*.

You can take everything away at any time, in one file, without asking anybody —
see step 7.

---

## What Seeker actually does

Every night it scrapes job boards, scores each role against your written work
history, and for the ones that score well it writes a resume tailored to that
advertisement and a cover letter to go with it. A dashboard shows the lot as a
filterable list.

The important part is the constraint:

> **Nothing will be written about you that is not in your file.** Not a number,
> not a tool, not a company, not a job title. A claim that cannot be traced back
> to something you wrote does not appear. Where a job asks for something you do
> not have, it is listed as a gap rather than papered over.

This is enforced by code, not by good intentions. Every generated document
records which parts of your file it drew on; a check rejects any figure in a
resume that is not in your file; another check refuses to let university
coursework be rendered under an EXPERIENCE heading. The trade is that Seeker is
only ever as good as what you write down, which is why step 4 is the whole job.

---

## Step 1 — Open the invitation link

It looks like `.../#/join/seeker_inv_...` and it works **once**. If you open it
twice, the second time will tell you so — that is not a mistake on your part, it
is what single use means. Ask for another and the old one expires on its own
anyway.

## Step 2 — Set up your account

One screen, and everything on it is yours to choose.

**A username and a password.** Twelve characters or more; a phrase you can
remember beats a short scramble. Nobody else ever sees it, including Danny —
there is no screen anywhere that shows him your password, and no way for him to
set it for you.

**An address for notifications**, or none. This is where a daily summary of
replies goes if you want one. It is not the mailbox that gets read; that is the
next paragraph, and keeping the two apart is deliberate.

**Whether Seeker may read your application email.** This is the one to actually
read rather than tick. The full wording is on the page — what is read, what is
never done with it, where it lives, who can see it, and how to delete it. Three
things worth pulling out:

- It reads mail about applications and records what kind of reply it is, the
  employer's own sentence, and which application it seems to be about. It never
  decides anything: a reply shows up beside the employer's words and *you* say
  what it means.
- Danny can open your dashboard as you, read-only, for up to an hour, with a
  banner naming both of you the whole time and a line in the log for every
  request. That exists so "it says nothing here yet" can be looked at rather than
  guessed at over a message.
- **It is optional.** Leave it unticked and no mailbox of yours is ever read;
  everything else works exactly the same. You can turn it on later in Settings,
  and off again, and off wins.

Nothing is read until you have both agreed *and* connected a mailbox, which is
Step 2b. Agreeing on its own reads nothing.

## Step 2b — Connect your mailbox, if you agreed

Settings has a panel for it. You will be sent to Google, which will tell you
exactly what is being asked for: **read-only access to Gmail**, and nothing else.
Seeker cannot send, delete or change anything, and you can take the access away
from your own Google account at any time without telling anyone.

If the panel says this machine has no Google connection set up, that is Danny's
side of it and not yours.

## Step 3 — Land on Setup

`#/setup` is a checklist computed from your actual profile. There are no
checkboxes: a step is done when the thing is done, and it comes back if you undo
it. Work down it.

## Step 4 — Write your USER.md

**This is the whole job, and it is where people give up.** It is a file about
your own career, in a format with rules, and it takes an hour or two to do
properly.

Read the worked example first: [`docs/example-profile/USER.md`](./example-profile/USER.md).
It is a fictional person, with one block of each kind, and every rule that
matters is annotated in a blockquote beside the thing it applies to. Copy the
structure. Do not copy the content.

The four rules that catch everybody:

1. **A blockquote is invisible; everything else is not.** Lines starting with `>`
   are never rendered into a document. Everything outside one can be printed
   verbatim on something an employer reads — including a note you wrote to
   yourself. Put notes in blockquotes.
2. **Every block needs a `Section:` line.** It decides which heading the block
   may appear under, and a block without one is treated as unusable. A profile
   where *some* blocks have it is worse than one where none do — that
   combination once produced fifty-six resumes with no EXPERIENCE heading at
   all, every sentence in them true.
3. **The id prefix is a claim.** `block:work-*` is paid employment,
   `block:study-*` is coursework, `block:extracurricular-*` is unpaid work.
   Rendering coursework as employment is a fabrication even when every fact in
   it is true.
4. **Write `[PLACEHOLDER]` for anything unsettled.** A block containing one is
   not cited at all, which is the correct outcome. Nothing guesses.

Run `npm run readiness -- --profile <you>` — or just reload Setup — to see what
is still missing.

## Step 5 — Fill in search.json

Which boards to search, which titles count, where you want to work. Smaller and
more specific is better to begin with; you can widen it once you see what comes
back.

## Step 6 — Connect a model

Scoring and letter-writing are judgement, and they run through *your* Claude
rather than through anything billed to this machine.

On Setup, under *connect a model*: create an access token, download
`mcp/seeker-mcp.mjs`, and paste the config it shows you into Claude Code or
Claude Desktop. It is one file with no dependencies.

The token reads and writes only your profile. It cannot change your password,
create another token, or administer accounts.

## Step 7 — What to expect, and when

**Nothing happens immediately.** The pipeline runs on a weekday morning
schedule, on a machine you do not have. So:

- Roles appear after the first run that includes your profile — usually the next
  morning. A dashboard with nothing on it that evening is normal.
- If the board ever looks empty, look at the top of it. A red banner means a run
  started and gave up, and says why. No banner and no roles means it genuinely
  found nothing.
- Scoring and letters wait until you have used your Claude on them. Roles will
  be scraped and sit there unscored until then.

## Whenever you like — take it all with you

Setup has a *take your record with you* section: one zip with your Source of
Truth, every evaluation, every resume and letter as text and PDF, your statuses
and notes, and the record of every application sent. It has a README that says
what each directory is, so nothing in it needs Seeker to read it.

You do not have to ask anyone, and nobody is told.

---

## If something is unclear

The instructions are the thing at fault, not you. Say which sentence stopped you
and it gets fixed here rather than explained in a message — that is the whole
point of there being a page.

## Where to read more

- [`multi-user.md`](./multi-user.md) — how accounts, isolation and viewing work
- [`mcp.md`](./mcp.md) — the model connection in detail
- [`checks.md`](./checks.md) — what the checks catch, and the one thing no check
  can catch
- [`auto-apply.md`](./auto-apply.md) — the unattended applier, which is off until
  you switch it on
