# Reading the replies

Applications go out. Then, over the following weeks, employers answer — and until
now nothing in Seeker knew that. The submission ledger recorded that something
was sent; the status of every one of those roles stayed whatever the operator
last typed, which for a system sending five a day means it stayed `Applied`
forever.

```bash
npm run email-scan -- --profile danny                 # read the mailbox
npm run email-scan -- --profile danny --dry-run       # classify, write nothing
npm run email-scan -- --profile danny --no-model      # pre-filter only, no tokens
npm run email-scan -- --profile danny --since 2026-07-01
```

It writes `sync/<slug>/email-signals.json`. The **Auto-applied** tab reads it.

## It records evidence, not a status

This is the whole design and it is the part that must not be simplified later.

CLAUDE.md is unambiguous: `status-overrides.json` is the operator's own record,
the pipeline never writes to it, and the outcome statuses are judgements only
they can make. A step that read the mailbox and set a role to `Rejected` would be
the pipeline writing the operator's file, however good its reasons were.

The pattern that satisfies what this is actually for already exists twice in the
repository — `contacts/<id>.json` beside `contact-state.json`, and the generated
cover letter beside `cover-letter-edits.json`. So:

| | |
|---|---|
| `email-signals.json` | pipeline artefact, regenerable, holds what the mail said |
| `status-overrides.json` | the operator's record, untouched by this step |
| the tab | shows the proposal next to the employer's own sentence |
| the button | calls the same status endpoint the dropdown calls |

A rejection email is a fact the employer stated rather than an inference, and
that is exactly why it is worth surfacing. It is still not the same thing as the
operator having read it and decided, and only the second belongs in their record.

### Nothing is ever produced by silence

CLAUDE.md: *never infer `Ghosted` from elapsed silence.* There is no code path
that emits a signal for an application, and no `SignalKind` reachable without a
message to point at. `proposedStatus` has no entry yielding `Ghosted`,
`Withdrawn` or `Archived` — those are decisions about what the operator is going
to do, not reports of what happened.

## The pre-filter is the point; the model is the small part

This mailbox takes daily job-alert digests from Indeed, Jora, SEEK and LinkedIn,
several of them 80 KiB of HTML. Measured on 10 August 2026 over a five-day
window: **141 messages, 128 dropped deterministically, 13 classified.**

Dropped without a token being spent:

1. known alert senders, and subjects that mark a listing digest;
2. SEEK's own application-confirmation templates — machine-generated, fixed
   subject, and they say only what the submission ledger already records. One
   night's autopilot run produces five;
3. anything the envelope cannot tie to an employer on file. The envelope carries
   the sender and subject, so this costs a string comparison.

That last ordering was a bug first. The original version read every non-noise
message *before* deciding anything, and `himalaya message read` is a network
round trip at ~2.2s: it ran for over two minutes without printing a line.
Envelope first, body second.

### Why there is a model call at all

Because keyword matching demonstrably does not work here, and that is recorded
rather than assumed. The note kept on this mailbox says most hits on
"unsuccessful" and "other candidates" are boilerplate — *"we will be in touch if
you are unsuccessful"* is an acknowledgement containing the word a rejection
filter looks for.

The live mailbox has a cleaner example. A real assessment invitation arrived as
*"Your Event ID for Grad 2027 [assessment] at [Employer] Banking
Corporation"*, from `DO-NOT-REPLY@criteriacorp.com`. No word in that subject
means "assessment", the sender is a testing vendor rather than the employer, and
no rule anybody would write catches it.

So the model gets a short, already-filtered message and returns two things: one
of six labels, and the sentence it rests on. It has no ability to write anything
else — the same structural argument `score.ts` makes.

About 700 tokens in and 60 out per surviving message, on a small model. This is
the only thing in the repository that calls OpenAI.

### The quote is load-bearing

On the first live run, two messages classified as rejections. The quote read:

> "the Full Stack Developer job with [employer] has closed"

A closed advertisement says the listing was taken down. It says nothing about the
candidate, and both applications were still live. Without the quote this would
have surfaced as two confident rejection proposals against roles still under
consideration; with it, the error was obvious in one glance. The prompt now
separates the listing's fate from the candidate's, and the same two messages
classify as `other`.

That is also what the quote does on screen. The operator reads one sentence and
can overrule a wrong classification without opening their mail.

## Matching a message to a role is tiered, and never promoted

The same rule contacts follow, for the same reason: a wrong match files a real
rejection against a live application.

| tier | strength |
|---|---|
| `seek-tracking-link` | a fact — SEEK's confirmation carries the ad's own id, tagged `TMC-AppConfirmed-anz-1-jobapplied` so the "similar jobs" decoys below it do not match |
| `sender-domain` | strong — the real `From:` header, not Himalaya's display-name column |
| `employer-name` | a guess that is usually right, and labelled as one |

**An ambiguous match resolves to no match.** Two employers named in one message
means neither is filed, because resolving it by taking the first ledger entry is
a guess wearing the clothes of a finding.

Three findings, all from wrong matches on real mail:

- **Generic words are not employers.** One bank's `... Banking Corporation`
  matched another's `... Banking Corporation Limited`; one agency's
  `... Recruitment` matched another's; a bank's `Talent Acquisition Team`
  matched an agency's `... Talent Group`.
  Industry words are now excluded, and a token shared by two employers on file
  cannot identify either.
- **Himalaya's `From` column is a display name**, not an address — "Criteria",
  "Acme Recruitment". The first version extracted a domain from it, never found
  one, and silently degraded to matching the display name while still labelling
  the result `sender-domain`. It now parses the real header.
- **An ATS is a postman, not a correspondent.** `JobAdder Pty Ltd` is in the
  ledger as an employer — it posted a role of its own — and mail relayed by
  JobAdder for three other companies matched it. One proposed an Assessment.
  Relay names are barred as senders *and* as company tokens; barring only the
  sender moved the match one tier down, where "jobadder" in an ATS footer matched
  just as wrongly.

An employer left with no distinctive token is reachable only through a SEEK link,
and the run prints which ones those are. That is the right outcome rather than a
shortfall: an unmatched signal is reported and ignored, a wrongly matched one
changes the status of an application that is still live.

## Where it runs

**Both hosts**, from `run-nightly.ps1` and from `pi-daily.sh`.

It was workstation-only until 10 August 2026, and the reason was the image: mail
is read through the Himalaya CLI, which was installed under `~/.local/bin` on
Windows and was not in `Dockerfile.pipeline`. That was recorded here as a hard
constraint, because a step placed in the Pi script without it would have failed
silently every night.

Adding Himalaya to the image removes the constraint, and it was worth removing.
The Pi runs on a timer whether or not the laptop is awake, and *"has anybody
replied to my applications"* should not depend on somebody opening a laptop.

```
Dockerfile.pipeline   himalaya v2.0.0, pinned, sha256-checked, per-arch
docker-compose.yml    ~/.config/himalaya -> /root/.config/himalaya, read-only
                      OPENAI_API_KEY from ~/seeker/.env, which compose auto-loads
pi-daily.sh           step 5b, between `audit` and `validate`
```

The version is pinned deliberately. `envelope search` renders a box-drawn table
that `email-scan.ts` parses by column, so a release that restyles that output
breaks the parse rather than erroring — and the checksum is there because this is
a binary fetched at build time and baked into an image that then signs into a
mail account.

### It is held back from the sync, not pushed

`email-signals.json` is in `HOST_LOCAL_FILES` in `sync-pi.mjs` — a third category
beside operator-owned files and credentials, for **pipeline output each host
regenerates in full from a source both can reach**.

Before the Pi could scan, pushing this file was the only way the dashboard ever
saw it. Now it is the opposite: a workstation that last scanned on Tuesday would
replace Friday's signals with Tuesday's, silently, because the file is the same
shape either way and neither host would report a conflict. Copying it across
transfers nothing the receiving host could not produce itself.

Running on both hosts is therefore wasteful rather than wrong — two scans of one
mailbox producing equivalent files that never meet. The Pi's is the one the
dashboard reads.

The step is `ContinueOnError` in both scripts: an unreachable mailbox or a
rate-limited API is a delivery that has not happened yet, not a run that failed.
The signals already on disk stay as they are.

## The credentials

Two, and neither is ever committed or baked into an image.

**`OPENAI_API_KEY`** lives in the gitignored `.env` at the repository root on each
host. On the workstation `pipeline/src/env.ts` reads it. On the Pi, compose loads
the same file from its own project directory and passes the variable into the
container — where the real environment wins over the file, so the value arrives by
the path hardest to get wrong, and a container started without it stops at
`requireEnv` with a message naming where to put it rather than reporting an empty
mailbox.

**The Gmail app passwords** stay on the host, `chmod 600` inside a `chmod 700`
directory, bind-mounted read-only. An image holding a live app password is a
credential that travels wherever the image does and outlives any decision to
revoke it.

The two `config.toml` files differ in exactly one respect, and it is why the Pi's
is written rather than copied: Windows reads the password with
`cmd /C type <path>`, which does not exist on Linux. The Linux copy uses
`cat $HOME/.config/himalaya/secrets/work.txt` — **`$HOME`, not an absolute path**,
because the same file is read on the host as `danny` and in the container as
`root`. Hardcoding either one gives a config that works where it was tested and
fails in the other place, and it fails as "no mail matched", which is
indistinguishable from a quiet mailbox.

## Known limits

- **One mailbox, one profile.** A profile with no Himalaya account configured
  has its mailbox reported as unreadable.
- **It cannot tell a recruiter's role from the employer's.** Where an agency
  applied on the operator's behalf, correspondence matches the agency, which is
  what the ledger records — so this is right, but it reads oddly beside an ad
  that named the end client.
- **Acknowledgements dominate.** Of 13 classified on the first live run, 11 were
  acknowledgements proposing nothing. That is the honest shape of a mailbox a
  week after applying, and the tab counts only proposals that would change
  something, so the badge stays meaningful.
- **The scan is a snapshot, not a stream.** A reply arriving an hour after the
  nightly run waits until the next one.

## The follow-ups are drafted every night, and none is sent

Added 8 October 2026 as step 9c (renumbered 9f on 29 October 2026, when it reached local main: prep-docs held 9c and the Glassdoor ratings 9e), `pipeline/src/followups.ts`, run by
`pi-daily.sh` straight after `outcome-lessons`. It reads the submission
ledger, SEEK's own confirmations and the replies in `email-signals.json`, and
writes `sync/<slug>/followups.json` and `followups.md` (and, with `--report`,
a dated copy under `reports/`). Three lists:

- **Replies that ask for something.** An interview, assessment, offer or other
  reply with nothing recorded for the role since it arrived: no status set, no
  "handled" mark on the To do page. Each carries the employer's words verbatim
  and a reply draft whose only sentence about the person is the sign-off.
- **Applications to chase.** A person wrote back (through SEEK's "X at Company
  via SEEK" relay or from their own address) and nothing since. Due fourteen
  days after applying or seven after their message, whichever is later. A role
  SEEK confirmed that no ledger holds is still listed, matched by employer and
  role as `outcome-lessons.ts` matches it.
- **Nothing to reply to.** Fourteen days or more with only SEEK's own
  confirmation or no mail at all. A quick apply nobody has answered has no
  thread to write in, and the list says so rather than inventing an address.

What leaves the list: a rejection, a status that ends the application, a
"handled" mark newer than the message, and an application over sixty days old
with nothing asked. Nothing is inferred from silence and nothing here sets a
status, writes the ledger or sends mail. The dashboard's To do page shows the
counts and names the file.

Two gaps it closes. A policy-authorised send never sets a status, so the
role-page "follow up" reminder, which fires a week after a role becomes
Applied, never fired for the 128 roles the autopilot had sent by 8 October
2026. And `server/src/outreach.ts` drafts only to a discovered email address,
which a SEEK application does not have, while the replies that matter arrive
from a named person in the SEEK thread or from their own address. That message
is the channel, and these drafts answer it.

Every draft keeps the rules the hand-written ones of 4 October kept: bracketed
placeholders for anything only the person knows, no reason given for any
delay, no constructed address, and nothing claimed about experience. The test
runs `findTells` over every body.

## Being told, rather than discovering

Signals are found by the nightly run and then wait to be discovered. For one
person who checks daily that is fine. For several people sharing one install,
some of whom will forget it exists for a week, an interview invitation noticed
four days late is a real cost.

`npm run digest` in `server/` builds a per-account digest of what has arrived
since that account was last told. `server/src/digest.ts` builds it;
`server/src/digest-send.ts` is the only thing that sends.

### Opt-in, off by default, and the caller's own

`config/users.json` gains an optional `notify` block. **Absent means off**, which
is the `modelAccess` rule again in the direction that matters most here: the
permissive default would send mail to somebody who never asked for it.

```json
"notify": { "signals": true, "email": "sam@example.com" }
```

Set through `GET`/`PUT /api/notifications`, which always read and write the
**caller's own** record. There is no `?username=` and none may be added: whether
somebody wants mail, and at which address, is a personal detail that has nothing
to do with administering profiles, and an administrator reading it would be the
"admin means may manage accounts, not may read everyone" line being crossed.

Two refusals, both for the same reason. Turning notifications on with no address
is refused, and an address that is not an address is refused, because a digest
that fails to send every night is indistinguishable from a quiet mailbox — which
is the exact failure this feature exists to remove.

`last_notified` is **not settable by a client**. It records what was delivered,
is written only by the sender, and only after a send succeeds. A high-water mark
advanced on a failed send is the one way this can silently stop working.

### No status change is reachable from a digest

This is the rule, and it is the one thing a notification can do that the
dashboard cannot.

A one-click *mark as rejected* in an email is a status change made by somebody
who has not read the message. The whole reason the dashboard shows the
employer's own sentence beside the proposal is that somebody reads it first, and
an email that shortcuts that has moved the decision from the operator to the
classifier. Step 9 reports; it does not decide; and a notification that decided
would be step 9 deciding by another route.

So a digest contains exactly one kind of link — the dashboard — and says outright
that nothing has been changed. The proposed status is deliberately **not** in the
text: a proposal belongs beside the full message, not beside a quote. A guessed
match is labelled a guess in the digest exactly as it is in the dashboard, for
the same reason it is tiered there.

`server/test/digest.test.ts` asserts all of that, including a presence assertion
beside the absence one — a digest that failed to render at all would otherwise
satisfy every "contains no action link" check.

### Seeker holds no mail credential, again

`SEEKER_DIGEST_COMMAND` names a program. The digest goes to its stdin and the
recipient is its last argument. There is no SMTP client, no server address, no
username and no password anywhere in this repository — the same position
`apply-accounts.json` takes, for the same reason, and it costs one line of host
configuration.

**The command has to exist inside the `seeker` container**, and the obvious
value does not, which is worth knowing before setting it:

```
SEEKER_DIGEST_COMMAND="himalaya message send"     # will not work as things stand
```

`himalaya` is installed in the *pipeline* image and its config is mounted into
the *pipeline* service. The digest runs in the app container instead, because it
reads and **writes** `config/users.json` — the opt-in, the address, and the
high-water mark — and that file is mounted read-only into the pipeline service
by design.

So there are two honest ways forward, and neither should happen by accident:

- point it at a transport that is already in the app image, or install a small
  one into it
- add himalaya to `Dockerfile` alongside a read-only mount of
  `~/.config/himalaya`, accepting a second copy of a pinned version and its
  checksum in a second file

A command that is not there is reported **by name, as a configuration problem**,
and no high-water mark moves — so a wrong value costs a log line rather than a
digest that silently never arrives.

The command is split on whitespace and run without a shell, and no digest
content reaches an argument, so there is nothing for a subject line to inject
into.

**With no transport configured, everything happens except the send.** The
digests are built and printed in full, the skips are reported by reason, and no
high-water mark moves. That is the `skipped_no_letter` shape: the work is done,
the result waits for the missing piece, and nothing pretends it happened.

Every skip reason is printed every run, including the zeroes — `not_opted_in`,
`no_address`, `no_profiles`, `nothing_new`, `unreadable` — because "0 digests" is
the same line whether nobody opted in, nobody had new mail, or every signals file
was unreadable, and those have three different next moves.

## Somebody else's mailbox, with their permission

Everything above is one mailbox: `HIMALAYA_ACCOUNT`, an app password in a
`chmod 600` file, and the operator's own account. That works for the person who
runs the install and does not extend to anybody else.

The obvious extension is the one option ruled out. Collecting a friend's app
password would store their mailbox credential on a Raspberry Pi and grant access
to their whole inbox rather than to application mail, which is exactly what
`apply-accounts.json` and `docs/auto-apply.md` were written to prevent. *Seeker
does not store credentials* stops being true the day it happens.

### Gmail, read-only, over OAuth

`server/src/gmail.ts`. They click connect, Google asks them, and Seeker holds a
refresh token it can exchange for short-lived access tokens. Better than an app
password on every axis that matters: scoped to reading, revocable by them from
their own Google account without telling anyone, and visible to them in a list of
connected apps.

It is still a credential and is treated as one:

- Refresh tokens live in `config/gmail-tokens.json`, beside `users.json`, and are
  **per-host**. `deploy-pi.mjs` carries that directory in neither direction and
  must never carry this one either.
- **No function returns a token and none may be added.** `status()` reports
  presence and the connected address — the same contract `apply-accounts.json`
  has for logins and the settings page has for the API key.
- Access tokens are exchanged on demand and held in memory only.
- Disconnecting **forgets, and does not revoke**. The endpoint says so in as many
  words, because implying otherwise would be a false assurance about somebody
  else's data: revoking is theirs to do, in their own Google account.

### Consent is checked at the read, not at the ask

`readMessageIds` refuses when `mayReadMailbox` says no, whatever the tokens say.
The check is there rather than in the caller because there will be more than one
caller, and a caller that forgets is a caller that reads somebody's mail without
permission.

The distinction it rests on is worth stating: **a stored refresh token is
evidence that Google was asked, not that this system was permitted.** Those are
different questions with different answers, and only the second is recorded in
`users.json`. `docs/multi-user.md` covers where that record comes from.

Every refusal is named — `no_consent`, `not_configured`, `not_connected`,
`revoked`, `failed` — and every one returns `ids: null`. An empty array means the
mailbox was read and held nothing matching. **The two must never merge**, which
is the same rule the liveness check and the dual-read comparison follow, for the
same reason: a mailbox that was never read and a mailbox with nothing in it look
identical in a count.

### The first connection is a probe

`gmail.ts` is written from Google's published API and **has never run against a
real project**, because that needs an OAuth client this repository does not have.
That is the rule `pipeline/src/extract/` states for adapters, unmet, and it is
recorded rather than discovered.

```
npm --prefix server run gmail-check -- --username alex
```

Reads ids and counts them. No bodies, no classification, nothing written. It
exists so the first live run of this code is a person deliberately checking,
rather than a nightly run three weeks later reporting a quiet mailbox.

### What Danny has to do

Create the Google Cloud project and OAuth client, configure the consent screen,
and put `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` and
`GOOGLE_OAUTH_REDIRECT_URI` in `.env` on the host. Unset, all of this is inert
and says so.

**`gmail.readonly` is a restricted scope.** Fine for a handful of named test
users on an unpublished client; anything wider is a verification process with a
security assessment attached. Worth knowing before it is a surprise.
