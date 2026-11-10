# To do: design

Approved in conversation on 7 October 2026. A page on the dashboard listing
what the person has to do next: online assessments to complete, interviews to
book or attend, and replies to deal with. It also gets a one-line banner at the
top of Today that links to it.

## What problem this solves

On 7 October 2026 the Pi's `email-signals.json` held nine replies from the past
week that asked Danny to do something: five interview invitations (a group
interview, a webinar, a chat, a recorded video, and one from August) and four
assessments (one employer's form twice, and two others). None had been acted on. No role had a
status set, and the diary (`stages.json`) had never been used on the Pi.

They were on the Auto-applied tab, as status proposals mixed in among 49
rejections and 31 acknowledgements. That tab's badge counts all of those
together, so an interview invitation looked like one more number. The other
pieces already existed: the diary on Today, and the closing-date and follow-up
reminders on Today. The missing piece was one place that says "this needs you",
with each item staying there until the person deals with it.

## Scope

In:

- A route `#/todo` with a "To do" entry in the side nav, right after Today, and
  a badge counting what needs the person.
- A one-line banner at the top of Today ("3 replies and 1 diary date need you"),
  linking to the page. It is hidden when the count is zero.
- Three sections on the page: replies to act on, the diary, and the closing-date
  and follow-up reminders.
- A small new operator-owned file recording replies the person marked as not a
  task or dealt with.

Out, deliberately:

- **Reading a date out of an email.** "Complete within five days" stays in the
  quote, and the person types the date. `meta.ts` already gives the reason for
  closing dates: a date read out of prose and wrongly parsed does not end up as
  a slightly-off label; it ends up as a missed interview.
- **Anything cleared automatically.** Nothing on this page takes an item off
  the list; only something the person did does. See "When a card clears", and
  "What the list cannot hold" for the one way the mailbox record can drop a
  reply.
- **A Gmail link.** `message_id` is the IMAP UID Himalaya reports (for example
  `16500`), not an RFC 822 Message-ID, so there is nothing for Gmail to open.
  Each message shows its sender, subject and date instead, which is enough to
  find it.
- **An MCP tool.** `seeker_todo` would be a natural read-only tool for Claude
  Desktop, but it needs adding on both transports (the drift test enforces that),
  and nothing asks for it yet.
- **Changes to Today's existing panels.** "In the diary" and `RemindersPanel`
  stay as they are; the banner sits above them.

## The rules this has to keep

- **Nothing infers a stage, and nothing is produced by silence.** Every write
  here is a click, made through the diary and status routes that already exist
  or through the new file. There is no item meaning "they have not replied".
- **The mailbox proposes, and the person decides.** A message is shown with the
  employer's sentence, quoted word for word, exactly as `email-signals.json`
  holds it. The proposed status is offered as a button and never applied on its
  own.
- **An absence must not read as "nothing to do"** (`docs/checks.md`). If the
  mailbox has never been read for a profile, the page says replies cannot be
  listed. If the signals file exists and will not parse, the page shows an error
  rather than an empty list.

## Data

### Inputs, all read-only here

| File | Used for |
|---|---|
| `email-signals.json` (pipeline artefact) | the messages, their kind, quote, proposal and role |
| `stages.json` (operator-owned) | each role's diary and its `updated_at` |
| `status-overrides.json` via `listDashboardJobs` | each role's current status, title and company |
| what `buildReminders` reads | the closing-date and follow-up reminders, unchanged |

### `sync/<slug>/replies-handled.json`: new, dashboard-owned

Written only by the server. It goes on `OPERATOR_FILES` in `scripts/sync-pi.mjs`
and in CLAUDE.md's Persistence list, because it records a decision only the
person made.

```json
{
  "handled": {
    "6289d0f8fa0d": { "how": "not-a-task", "at": "2026-10-07T09:12:00.000Z" },
    "f7a9a6dbf9fb": { "how": "dealt-with", "at": "2026-10-07T09:13:00.000Z" }
  }
}
```

- Keys are signal `id`s: `sha1(message_id|subject)` from `email-scan.ts`. They
  stay the same across rescans for as long as the mailbox's UIDs do.
- `how` is `not-a-task` or `dealt-with`. Nothing else is stored.
- It is written under `acquireLock` and with `writeFileAtomic`, re-reading
  before each write, as `special-requests.json` is.
- An absent file means nothing has been marked. A file that exists and will not
  parse is an error, never an empty map, because reading it as empty would
  bring every dismissed item back.

## Which messages make an item

Only these signal kinds can make an item: `assessment`, `interview`, `offer`
and `other`. `other` is included because "replies" means correspondence that
might need an answer. A misread one, like the password-change notice filed as
`other`, costs one "Not a task" click. `acknowledgement` and `rejection` never
make an item on their own.

**Matched replies are grouped by role** (`job_id` not null). For each role:

1. Take its signals newest first.
2. The item's *open window* starts after the person last recorded anything for
   that role. That is the latest of:
   - the role's diary `updated_at`;
   - the time of the latest `handled` entry for one of its signals;
   - the status override's `updated_at`, when that status is terminal.
3. The role has an item when at least one item-making signal falls inside the
   open window.
4. The item shows **every** signal for that role inside the window, of any kind,
   newest first. A rejection that arrived after an interview invitation is
   therefore shown on the same card. So is one employer's "all sessions are
   now full", beside its invitation from the same day.

**Unmatched replies** (`job_id` null) of an item-making kind are one item per
signal, labelled with the `company` and `role` that the email scan read from the
message. They are open until that signal has a `handled` entry.

**Replies matched to a role that is not on the board.** Found during the live
check: the mailbox matches replies against the submission ledger, and 20 of the
62 role ids in the Pi's signals were ledger keys with no evaluation. Some were
`imported:seek:<n>`, for applications recorded from SEEK's own activity page;
others were `seek-activity:<company>|<title>`. One of them was an
interview invitation. The job-id guard refuses both shapes on every route, so
these roles have no page, no diary and no status to record against. They are
still grouped by role, with `on_board: false`, named from the message's
`company` and `role`, with no link, and cleared the way an unmatched reply is,
through `replies-handled.json`.

**What the list cannot hold.** Found while checking the live data:
`email-scan.ts` rewrites `email-signals.json` on every run. It reads from the
later of the first application on file and 120 days ago, and classifies every
reply again. A reply older than that window, or one a later run labels an
acknowledgement or drops for an unverifiable quote, therefore leaves the list
with nobody acting, and an August invitation will age out in early
December. The page header says this. Keeping past signals on the server to
prevent it would be a second record of the mailbox, so it is stated rather than
worked around.

Within the window, old replies are not hidden by age. A reply nobody has dealt with stays, sorted
after the recent ones and showing its age, whether that is "2 days ago" or
"2 months ago".

## When a card clears

Only by the person, in one of these ways:

| Action | Writes | Through |
|---|---|---|
| **Add a date**: something still to come (an interview on the 14th, a test due Friday) | a diary stage with `expected: true` | `GET` then `PUT /api/jobs/:id/stages` (existing) |
| **Done it** | a diary stage dated today, with `expected: false` | the same |
| **Not pursuing**, after a confirmation dialog | status `Withdrawn` | `PATCH /api/jobs/:id/status` (existing) |
| **Not a task** | `not-a-task` for every signal on the card | `POST /api/todo/handled` (new) |
| **Dealt with**, on cards with no role on the board | `dealt-with` for those signals | the same |

A matched card also clears when the role's status is set to a terminal one
(`Rejected`, `Ghosted`, `Withdrawn`, `Archived`, via `TERMINAL_STATUSES`) from
anywhere on the dashboard, because the application is over. That status counts
from when it was set, like any other record. An employer writing again after a
rejection to invite an interview reopens the card, rather than being hidden
behind a status that no longer describes what is happening.

**Set status to …** is shown when the newest signal on the card that proposes
a status at all proposes one that differs from the current status.
Acknowledgements and `other` replies propose nothing, so one employer's
acknowledgement arriving after its interview invitation does not hide
"Interviewing". It uses the same status route as the
Auto-applied tab. It does **not** clear the card: setting "Interviewing" records
that an interview is happening, and the interview still has to be booked. The
exception is when the proposed status is terminal, because then the rule above
applies.

"Add a date" and "Done it" open one small inline form:

- a kind select over `STAGE_KINDS`, pre-selected from the signal (`assessment`
  becomes `technical-assessment`, `interview` becomes `interview`, `offer`
  becomes `offer`, and anything else becomes `other`);
- a date, required, typed by the person (today for "Done it");
- for "Add a date", an optional "have ready" field (`prepare`).

The client appends the stage to the role's current timeline and writes the whole
timeline back, which is the existing route's contract. Because the diary's
`updated_at` then falls after the newest message, the card clears.

A newer email for the role reopens the card, because it falls outside what was
recorded.

## What "needs you" counts

One number, computed by the server and used by the side-nav badge, the Today
banner and the page heading, so the three cannot disagree:

- open reply items, plus
- expected diary stages that are today, tomorrow or already past
  (`days_away <= 1`).

Reminders are listed on the page and **not** counted. The first version also
counted reminders in the `overdue` and `today` buckets. On the Pi that made the
badge read 68: sixty overdue "send a follow-up email" reminders, the oldest 63
days, sat on top of eight interview and assessment replies. That is the
everything-counted-alike badge this page was built to replace, so the count
was narrowed the same day.

## Server

`server/src/todo.ts`:

- `buildTodo(dirs, now)` returns a `TodoView`:
  `{ generated_at, mailbox, replies: ReplyItem[], diary: UpcomingStage[], reminders: RemindersView, needs_you }`.
  - `mailbox` is `{ state: "read" | "never" | "unreadable", scanned_at: string | null }`:
    - **`never`**: `email-signals.json` is absent (`ENOENT`).
    - **`unreadable`**: the file exists and will not parse. `replies` is then
      empty and the page draws the error instead of the list.
  - `ReplyItem` is
    `{ key, job_id | null, on_board, company, job_title, status | null, proposed_status, signals: TodoSignal[], latest_at }`,
    sorted newest first by `latest_at`.
  - `diary` comes from the existing `upcoming()`, and `reminders` from the
    existing `buildReminders()`. Nothing is re-derived.
- `markHandled(dirs, signalIds, how, now)` refuses an empty list, an unknown
  `how`, and any id that is not in `email-signals.json`. That keeps a crafted
  request from writing arbitrary keys, the same way `employers-edit.ts` refuses
  an entry that discovery did not return.

Routes, both through `resolveDirs`:

| Route | Does |
|---|---|
| `GET /api/todo` | `buildTodo`. 500 if a file it must read exists and is broken. |
| `POST /api/todo/handled` | `{ signal_ids, how }`. 200 with the new `TodoView`, 400 naming any unknown id. |

An impersonating administrator is refused the POST by `requireAuth`, as on every
other write.

## Dashboard

- **`router.ts`**: a route named `todo` at `#/todo`.
- **`SideNav.tsx`**: a "To do" entry after Today, with a badge showing
  `needs_you`. The badge is hidden while loading and when the count is zero,
  following the setup badge's rule that a 0 shown before the answer arrives
  reads as "all done".
- **`TodayView.tsx`**: a one-line banner above everything else, such as "3
  replies and 1 diary date need you", linking to `#/todo`. It is hidden at zero
  and on a failed fetch, so Today never goes down because of it.
- **`components/TodoView.tsx`** (new):
  - The header shows the `needs_you` count and when the mailbox was last read.
  - **Replies to act on**: one card per item, showing company, role (linked to
    the role's page), status badge, and each message's date, sender, subject and
    quote. The buttons are those in "When a card clears", with the inline form
    for dates. A `never` mailbox shows "This profile's mailbox has never been
    read, so replies cannot be listed here" instead of an empty list. An
    `unreadable` mailbox shows an error.
  - **In the diary**: expected stages, with any past ones first, as on Today.
  - **Closing soon / follow up**: renders the existing `RemindersPanel` with the
    embedded `RemindersView`.
- `types.ts` gets `TodoView`, `ReplyItem` and `TodoSignal`; `api.ts` gets
  `fetchTodo`, `markRepliesHandled` and an `appendStage` helper (GET then PUT).
- Everything is built from the kit in `dashboard/src/ui/`, and "Not pursuing"
  confirms through `confirmDialog`. It must pass `design-lint.test.ts`.

## Documentation

- CLAUDE.md, under "The mailbox reports; it does not decide": a short paragraph
  saying that the To do page lists replies needing action, that an item clears
  only by the person's record, and naming `replies-handled.json`. Also an entry
  in the Persistence list of operator-owned files.
- `scripts/sync-pi.mjs`: add `replies-handled.json` to `OPERATOR_FILES`.

## Testing

`server/test/todo.test.ts`, against a temporary profile directory:

- replies grouped by role, showing every signal in the open window newest first;
- acknowledgements and rejections alone make no item;
- a card cleared by a diary `updated_at` after its newest message, and reopened
  by a newer message;
- cleared by a terminal status set after the newest message, reopened by a
  message after that, and not cleared by a non-terminal status;
- cleared by `markHandled`, and reopened by a newer message;
- unmatched replies as one item each, cleared by `dealt-with`;
- `markHandled` refusing an unknown id, an empty list and an unknown `how`;
- `mailbox.state` correct for `never` and `unreadable`, and a broken
  `replies-handled.json` causing an error rather than reading as empty;
- the `needs_you` arithmetic;
- a static check that both routes call `resolveDirs`.

Also:

- `dashboard/test/design-lint.test.ts` passes, and the server, pipeline and
  dashboard unit suites stay green.
- A live check: run the server against a scratch root holding a copy of the
  Pi's `email-signals.json` and danny's evaluations. The page should show the
  nine replies, and "Add a date", "Done it", "Not a task" and "Not pursuing"
  should each be exercised in the browser pane.

## Deployment

Merge to `main` with `--ff-only` from the root, then `deploy-pi.mjs`. If SSH
drops mid-build, use the detached build on the Pi, as on 5 October. No data
migration is needed: `replies-handled.json` starts absent, which means nothing
has been marked.
