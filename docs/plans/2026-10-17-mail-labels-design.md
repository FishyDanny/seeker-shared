# Coloured Gmail labels, applied by step 9d

Agreed with Danny on 7 October 2026 and built on 17 October 2026.

## Why

The job mailbox (operator@example.com) held thousands of threads, and most of
them were unread. Most were SEEK, LinkedIn, Indeed, Jora and Glassdoor digests.
Interview invitations were in there and got missed. One example:

- "Interview Invitation with [employer]" arrived one morning.
- "Interview Now Full" followed that afternoon.
- Step 9 classified the invitation correctly, but it ran once each morning, so
  it saw the invitation the next morning. By then every session was full.
- Another employer's thread ("the position has now been filled") never
  reached step 9 at all. Nothing in the ledger matched it.

Danny asked for "a colourful tag system much like what Gmail has but automatic
using AI". He had tried a service a year earlier, and it left four coloured
labels behind: `1: Job Alerts`, `2: OA`, `3: Interviews` and `4: Rejections`.

## What it does

`pipeline/src/mail-label.ts` is step 9d. It runs every 15 minutes on the Pi and
looks at Inbox mail it has not handled before. For each message it does one of
three things:

- applies one coloured label;
- applies one coloured label and a star;
- leaves it alone.

| Label | Colour | Star | Decided by |
|---|---|---|---|
| `1: Job Alerts` | purple (existing) | no | sender and subject rules, no model |
| `2: OA` | orange (existing) | yes | model (`assessment`) |
| `3: Interviews` | yellow (existing) | yes | model (`interview`) |
| `4: Rejections` | blue (existing) | no | SEEK's notice without a model, otherwise the model |
| `5: Offers` | green | yes | model (`offer`) |
| `6: Applied` | light grey | no | SEEK's confirmation without a model, otherwise the model (`acknowledgement`) |
| `7: Recruiters` | teal | yes | model (`recruiter`) |
| `8: Replies` | red | yes | model (`correspondence`: a person writing about work) |
| `9: Updates` | mint | no | SEEK's notices without a model, otherwise the model (`other`) |
| `10: Opportunities` | pink | no | model (`opportunity`) |
| `11: Newsletters` | brown | no | sender rule, otherwise the model (`newsletter`) |
| `12: Social` | dark blue | no | LinkedIn notification rule, otherwise the model (`social`) |
| `13: Account` | dark grey | no | SEEK's sign-in code rule, otherwise the model (`account`) |
| *(none)* | | no | the model says `unrelated`, or the mail is Seeker's own |

Labels 8 to 13 were added on 18 October 2026, when Danny asked for as many
kinds of mail as possible to be labelled. Under the first seven, 595 of 1,481
messages had none. On 98 recent messages, 2 now do. Each entry records the
label set that decided it (`taxonomy`). Mail the first set left unlabelled is
decided once more; mail that carries a label never is.

When a message is a close call, interview, assessment and offer lean towards
being labelled. Rejection does not. A real invitation filed under Rejections is
the worst mistake available here; a missed rejection costs nothing.

When a run labels an interview, assessment or offer, it starts step 9 and then
9c (`prep-docs`) for that profile, in the same container. The To do page and its
next-steps document then show the item minutes later, not at the next scheduled
scan.

## The rule this reverses, and what still holds

CLAUDE.md said step 9 "writes `email-signals.json` and nothing else." That is
still true of step 9. Step 9d is a separate step, and it writes to the mailbox.
That is new, so it is held to these rules:

- **Two writes and no others.**
  - Copy an Inbox message into one of the named label folders. Gmail
    treats an IMAP COPY into a label's folder as adding that label. The message
    stays in the Inbox and stays unread. This was checked on the live mailbox
    on 17 October.
  - Add the `flagged` flag, which Gmail shows as a star.

  `mailWriteArgs` and `assertReadArgs` in `mail-labels.ts` are the only things
  that build Himalaya arguments. They refuse anything else, and a test checks
  that they do:
  - marking a message read;
  - deleting, moving or expunging a message;
  - removing a label or a star;
  - creating a folder;
  - copying into any folder outside the label set.
- **Never fight the person.** Each message is recorded in
  `sync/<slug>/mail-labels.json` and is not touched again. A label or star the
  person removes stays removed.
- **No status, no stage, nothing the dashboard owns.** A label is Gmail's record
  of what kind of mail this is. It is not Seeker's record of what happened to an
  application. `status-overrides.json` and `stages.json` stay out of reach.
- **Every model-chosen label carries a verbatim quote.** If the quote is not in
  the message, the answer is thrown away and no label is applied. This is the
  same check step 9 uses (`quoteIsVerbatim`).
- **Only mailboxes Himalaya reads.** `mailAccountFor` must name the profile's
  account, and an account must own the profile (`ownership.ts`). A Gmail account
  connected through `server/src/gmail.ts` has a read-only scope and is never
  labelled. Widening that scope is a separate decision.

## One classification per message

The classifier moves out of `email-scan.ts` into `mail-classify.ts`.

- Step 9's prompt is unchanged, byte for byte.
- The labeller asks the same question with two more answers:
  - `recruiter`: somebody reaching out first;
  - `unrelated`: newsletters, social notifications, receipts, account notices,
    personal mail.

Step 9 reuses the labeller's answer instead of asking again when all of these
hold:

- the message's RFC Message-ID and subject match a record entry;
- the recorded kind is one of step 9's six;
- the recorded quote is still verbatim in the body step 9 read.

A reused signal records `classified_by` as `<model> (mail-label)`, so its source
stays visible. A message the labeller called `recruiter` or `unrelated`, but
which step 9 ties to an application, is classified again by step 9's own
prompt: the two answered different questions.

A side effect: step 9 runs about seven times a day and re-asked the model about
roughly 90 replies each time. For anything since 1 September 2026 it now reuses
the record.

## The record: `sync/<slug>/mail-labels.json`

```json
{
  "version": 1,
  "slug": "danny",
  "last_run_at": "2026-10-17T11:30:02.120Z",
  "last_error": null,
  "last_counts": { "listed": 52, "already_handled": 49, "...": 0 },
  "scan_owed_since": null,
  "entries": {
    "<rfc822 message-id, or uid|subject when there is none>": {
      "uid": "17038",
      "message_id": "<example-message-id@mail.example.com>",
      "received_at": "2026-10-17T09:15:35Z",
      "from": "Chris Recruiter <chris@acmefinance.com.au>",
      "subject": "Re: Thanks for today!",
      "kind": "interview",
      "label": "3: Interviews",
      "starred": true,
      "quote": "...",
      "classified_by": "gpt-4o-mini",
      "decided_at": "...",
      "attempts": 1,
      "state": "done"
    }
  }
}
```

- **Kept per host.** It is in `HOST_LOCAL_FILES` in `sync-pi.mjs` and is never
  carried between hosts. The workstation does not run this step.
- **A file that exists and will not parse stops the run.** It is never read as
  empty. An empty record would re-label mail the person had un-labelled.
- **Pruned after 130 days.** That is step 9's window plus ten days. A run
  with no `--since` lists at most a fortnight back, so an entry older than
  that cannot be re-touched.
- **Written atomically**, under `sync/<slug>/.mail-label.lock`. A second run
  exits 4 straight away.
- **Rejected answers are retried.** A model answer that is unusable or
  unverified leaves the entry `pending`, and the next run tries again. After
  three attempts it is `gave-up` and is not tried again.
- **Not attempts:** these are not recorded at all, so the next run meets the
  message as new.
  - The provider not answering (network, timeout, HTTP error). After the
    first such call the run stops asking for the rest of that run.
  - A message that would not read.
  - A message past this run's budget.

  This was added after the review on 17 October 2026.

## Limits

- **AI calls.** At most 60 per run, set by `--max-calls`. The one-off catch-up
  uses `--since 2026-09-01 --max-calls 500`.
- **Listing window.** Mail from the last two days, or back to the oldest
  message still pending if that is within a fortnight (`defaultSince`), up to
  4,000 envelopes. `--since` overrides this.
- **Reads.** Messages are read in parallel, six at a time, as step 9 does.

## Who runs it

`scripts/pi-mail-label.sh` runs on `seeker-mail-label.timer`, at user scope with
no `Requires=docker.service`, every 15 minutes. It runs every profile directory
that has a USER.md. A profile with no mailbox, or one no account owns, is
skipped by name with exit 0, as step 9 does. It prints the profile count, and
zero is a failure.

## Proof it is alive

`last_run_at` and `last_error` reach the To do page as "Mail last labelled
11:38", or as the error. A labeller that has stopped then looks stopped, not
like a quiet inbox.

## Not built, deliberately

- **Archiving alert digests out of the Inbox.** Danny chose labels and stars
  only. If he wants it, a Gmail filter he owns is the right tool, and it is not
  the model's decision.
- **Labelling an OAuth-connected mailbox.** It would need `gmail.modify`.
- **Re-labelling a message whose classification changes later.** Each message
  is decided once.

## Review of every label, 20 October 2026

Danny asked whether the thirteen labels made sense or needed more separation.
Each label held one kind of mail, and no new label was needed. Three rules
were wrong:

- **A failed quote now gets one re-ask in the same run.** One employer's
  shortlist and phone call was given up after three runs, because the model
  fixed "consulatnts" in its quote. The re-ask names the failure and asks for
  the typos as written. The verbatim check itself is unchanged. An interview,
  assessment or offer that still fails is recorded with `claimed_kind` and
  listed on the To do page. It gets no label, no star and no quote.
- **LinkedIn's "Your application to X at Y" is now read as a rejection.** The
  message body is read for LinkedIn's `email_jobs_application_rejected`
  template name. Its "your application was sent to" notice is Applied. From
  18 to 20 October a rule had filed both as Updates.
- **The model may now answer `job-alert`.** The prompt had called digests
  unrelated, so 37 digests from senders no rule lists were filed as
  newsletters or opportunities.

`TAXONOMY_VERSION` 5 re-decides what was given up. Mail that already carries a
label keeps it.
