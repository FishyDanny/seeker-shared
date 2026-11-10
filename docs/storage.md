# Where Seeker's data lives

Everything is files on a disk. This document records what that costs, what a
database would and would not fix, what must never move into one, and the order
in which any of it should happen.

Written 19 August 2026, when the plan became "several people's records on one
Raspberry Pi" and the filesystem stopped being obviously right.

---

## First, the thing a database does not fix

The stated reason for wanting one was to stop personal data living in git. That
is a real problem and it was real that day: two profiles' `USER.md` files
were tracked, so anybody added as a collaborator would
have read two people's complete employment histories, permanently, because
deleting a file in a later commit does not remove it from history.

It is fixed by two lines:

```
git rm -r --cached profiles/
echo "profiles/" >> .gitignore
```

`sync/` was already ignored. Nothing else personal was tracked. **A database
buys the other reasons, not this one** — and it is worth being clear about that
before paying for a migration, because the migration is not small.

Note what remains: the files are still in the history of every commit before the
untracking. That is acceptable for a private repository nobody else has. It is
not acceptable as the basis of a public template, and the answer there is a
fresh repository rather than a history rewrite.

---

## What is actually stored, and how much of it

Measured on the workstation, `danny` profile, 19 August 2026:

| Kind | Count | Notes |
|---|---|---|
| `raw/` scraped ads | 2188 | pipeline output, regenerable by re-scraping |
| `jobs/` evaluations | 1340 | pipeline output, regenerable by re-scoring |
| `resumes/` | 1376 | 666 text bodies, 710 rendered PDFs |
| `cover-letters/` | 149 | generated JSON plus PDFs |
| `contacts/` | 107 | pipeline output, regenerable |
| `apply-plans/`, `apply-runs/` | 43 | pipeline output |
| `queue.json` | 300 KB | rebuilt every prefilter run |
| `liveness.json` | 298 KB | |
| `applyability.json` | 216 KB | |
| `submission-ledger.json` | 31 KB | **irreplaceable** |
| Total | 44 MB | plus 7.6 MB for a second profile |

44 MB is not a scale problem. The problems are shape problems.

### What actually hurts

1. **Every board load reads 1340 files.** Cold load is about ten seconds on the
   workstation and will be several times worse on a Pi. There is no index, no
   cache and no pagination. This is issue #22 and it is the strongest single
   argument for a store.
2. **Nothing can be asked a question.** "Which applications at score 80+ got a
   reply within a fortnight" means walking three directories and two JSON files
   in application code. Issue #26 wants exactly this, and every future question
   like it needs its own bespoke walk.
3. **Per-person hosting is per-person directories.** Workable, and it is what
   `resolveDirs` already enforces well. It becomes awkward at the point where a
   backup, a quota or a retention policy has to be applied per person.

---

## The three things that must not move

These are not preferences. Each one has a specific argument already recorded
elsewhere in this repository, and moving it discards the argument.

### `profiles/<slug>/USER.md` stays a file

The settings page edits the Operator Profile bullets **in USER.md itself**, and
CLAUDE.md records why that is not a violation of the single-source rule: the
rule says the dashboard must not *hold* these facts, not that they can never be
edited. The safety argument for editing a Source of Truth from a web form is
`assertOnlySectionChanged`, which compares every line outside the edited section
**byte for byte** and refuses the write if any of them moved.

That argument does not survive translation into a document store. There is no
byte-for-byte comparison of a document that has been parsed into fields and
written back. `validate.ts`, `placement.ts`, `readiness.ts` and `stale.ts` all
read the file as text, and `guardrail8.ts` reads rendered bodies against it.

It is also, plainly, a file a person writes in an editor about their own career.
The correct fix for "it should not be in git" is that it is no longer in git.

### `sync/<slug>/submission-ledger.json` moves last, or never

CLAUDE.md: the only record that an application was actually sent, and losing it
means applying to those employers a second time where they can see it. It is
append-only, merged by stable entry id, and held back by `sync-pi.mjs` for the
same reason.

A migration bug in a regenerable artefact costs a re-run. A migration bug here is
irreversible and is visible to strangers who are deciding whether to employ
somebody. And moving it into a database on an SD card with no backup makes its
durability *worse*, not better, until issue #11 lands.

### Sessions stay signed rather than stored

`docs/multi-user.md` records the decision: the cookie is
`<userId>.<expiry>.<passwordChangedAt>.<hmac>`, and there is no session table to
grow, leak, or lose on restart. `passwordChangedAt` inside the signature is what
makes a password change sign out every other device without any store at all.

Redis would be the obvious place to put sessions and it would reverse all of
that for nothing. Redis has two better jobs, below.

### Also not moving: the rendered PDFs

710 of them, and more every night. Binaries do not belong in documents, and
GridFS is a second system to operate for no benefit. They stay on disk beside
the text bodies that generated them.

---

## What should move

The derived, queryable, regenerable set, and nothing else:

- `raw/` — scraped ads
- `jobs/` — evaluations
- `queue.json`, `liveness.json`, `applyability.json`
- `contacts/`, `apply-plans/`, `apply-runs/`
- resume and letter **text**, alongside the files rather than instead of them

Every item there can be rebuilt by re-scraping and re-scoring. That property is
what makes the migration safe: a bug loses time, not evidence.

The operator-owned files — `status-overrides.json`, `correspondence.json`,
`actions.json`, `job-meta.json`, `cover-letter-edits.json`, `contact-state.json`,
`apply-answers.json`, `apply-authorisations.json`, `apply-accounts.json` — are a
judgement call. They are small, they are the operator's own record, and they are
exactly the files where a migration bug is unrecoverable. They should move in a
later phase than the pipeline output, if at all.

---

## Which store

The three candidates, as they were weighed. Kept rather than deleted, because a
decision with the rejected options removed reads as though there were never any.

| | Fits if | Argument for | Argument against |
|---|---|---|---|
| **MongoDB** | Pi 5 | The artefacts are already documents; an evaluation maps to a document with no translation. Danny has used it | Will not run on a Pi 4. Weakest of the three at the relational questions issue #26 asks |
| **PostgreSQL** | any Pi | Runs on anything. The data is more relational than it looks — profiles, evaluations, statuses, ledger entries, signals. `jsonb` keeps the document shape where it is genuinely a document | A schema to maintain, and migrations to write |
| **SQLite** | any Pi | No service at all. Backed up by copying one file, which composes with issue #11 rather than complicating it | One writer, which is fine now and awkward if the pipeline and server ever write concurrently |

MongoDB 5.0 and later require ARMv8.2-A, specifically the LSE atomic
instructions. A Pi 4 is a Cortex-A72, which is ARMv8-A, and the official builds
will not run on it; a Pi 5 is a Cortex-A76 and is fine. MongoDB 4.4, the last
release without the requirement, reached end of life in February 2024. That fact
is what this decision was gated on, and it was settled by running the image
rather than by reading a spec sheet:

```
uname -m
lscpu | grep -i 'model name'
docker run --rm mongo:7 --version
```

## Decided, 20 August 2026: PostgreSQL

**The Pi is a Pi 5.** `docker run --rm mongo:7 --version` was run on the machine
itself rather than a model number read off an invoice, and it printed a version
instead of dying on an illegal instruction. So the CPU gate is open and all three
candidates were live when the decision was made. Mongo was not ruled out by the
hardware; it was not chosen.

Five reasons, in the order they carried weight.

**1. The decision no longer depends on the CPU, and that is the point.** This
issue existed because a store was nearly chosen on an assumption about a
processor. Choosing the one candidate that runs on any Pi means the same
decision survives the Pi being replaced, moved into a VM, or run on somebody
else's machine when a second person hosts their own copy. A choice that has to
be re-litigated when the hardware changes is a choice that will be re-litigated
badly, at the worst moment.

**2. SQLite's advantage has already been spent.** Its argument was *no service at
all* — one file, copied by the backup script, no container. That was true when it
was written and stopped being true when #22 landed: Redis is in `docker-compose`
now, behind the `cache` profile. The install already runs a data service, so
avoiding a second one buys much less than it did, while the one-writer
constraint stays exactly as awkward. The pipeline container and the app container
both write, and "fine now, awkward later" is a description of a problem arriving
on a night when somebody is trying to apply for something.

**3. The data is more relational than the artefacts look.** An evaluation is a
document. But the questions worth asking are joins: which blocks does every
document rest on (`block-mirror` already computes this by scanning), which
applications does a mail signal match, which employers appear in the ledger under
how many names. `jsonb` keeps the document shape wherever it genuinely is one, so
the Mongo argument — *an evaluation maps to a document with no translation* — is
not given up. It is kept, alongside the joins.

**4. `pg_dump` composes with the backup that already exists.** #11 shipped a
script that archives the irreplaceable files; a logical dump is one more command
in it, restores to a different major version, and is diffable text. A database
living on an SD card needs its durability story to be boring, and "copy the data
directory while the server is running" is not boring.

**5. Familiarity is real and it is the weakest of the five.** Mongo is the one
Danny has used. That is worth something on a project maintained by one person in
evenings, and it is worth less than the four above, because the schema here is
small and mostly already written down in `pipeline/src/types.ts`.

### What this does not decide

**Nothing has moved, and nothing moves next.** The next step is step 4 below:
dual-read and compare for a week, serving the filesystem answer and logging every
disagreement. That order is the whole safety argument, and it is unchanged by
having a name for the store.

The decision is also cheap to reverse *right now*, which is why it is worth
making now: no data is in it, no schema is written, and reversing it costs the
paragraph above rather than a migration. It stops being cheap the moment step 4
starts, which is the point at which it should stop being reopened.

---

## Where Redis earns its place

Two jobs, both already filed as issues, both revertible in an afternoon:

1. **The board index cache (#22).** A derived, disposable projection of what the
   board needs — id, title, company, score, status, dates, which documents
   exist. Invalidated whenever the pipeline writes. This is the single biggest
   user-visible win available and it does not require the document store to be
   decided first.
2. **Persisting the sign-in throttle (#31).** Currently a `Map` in the process,
   cleared by every restart, and honest in its comments about being a speed bump.

Both are caches or counters. Nothing that matters is lost if Redis is flushed,
which is the property that makes it safe to add first.

**Not** sessions, for the reason above.

---

## The order

The sequence matters more than the choice of store.

### 0. Untrack profiles (done, 19 August 2026)

Closes the stated problem immediately and independently of everything else.

### 1. The seam, with the filesystem behind it

`server/src/storage.ts` exists and holds the one rule the migration turns on:

> An empty result and an unavailable store are different answers and must never
> be returned as the same value.

This was already broken before any database existed. `listJobs` caught a
`readdir` failure, logged it to a console nobody reads, and returned `[]` — so an
unreadable jobs directory rendered as a board with no roles, which is what a
quiet week looks like. The endpoint above it had a 500 path that could never
fire. It now throws `StorageUnavailableError` and the endpoint answers **503
with a distinct code**, on the same reasoning that makes the MCP write endpoints
answer 422 rather than 500: a store that is unreachable and a server with a bug
are different situations with different next moves.

Partial reads are reported too. A profile with 1340 evaluations where 300 fail to
parse used to render 1040 roles and say nothing, and the missing 300 looked like
roles that were never scraped.

Remaining work in this phase: extend the same discipline to the other readers —
`raw.ts`, `contacts.ts`, `apply.ts`, `cover-letters.ts` — and to the pipeline's
own reads. There are about 65 files calling `readFile`, `writeFile` or `readdir`
directly, and that number is both the cost of the migration and the reason the
seam has to come first. It is the same shape as `resolveDirs` being the single
chokepoint that made per-user isolation a one-site change rather than 41 audits.

### 2. Redis for the board index

The first thing that uses new infrastructure, chosen because it is the most
visible improvement and because deleting the container reverts it completely.

### 3. Decide the store, with the CPU flags in hand (done, 20 August 2026)

### 4. Dual-read and compare before dual-write (harness built 20 August 2026)

Read from both, compare, log every disagreement, serve the filesystem's answer.
Run it for a week. Only then write to both, and only then read from the database
alone. Writing to both first means a bug corrupts the new store while the old one
still looks fine, and the comparison that would have caught it never runs.

The harness exists now and the week has not started.

```
docker compose --profile store up -d postgres
SEEKER_STORE_URL=postgres://seeker:seeker@localhost:5433/seeker \
  npm --prefix server run dual-read -- --profile danny
```

`server/src/store/pg.ts` holds the projection and `server/src/store/dual-read.ts`
compares. **Nothing in the serving path consults the store** and nothing writes
to the filesystem; a request gets the filesystem's answer every time, for as long
as this lasts. The Postgres container sits behind the `store` compose profile, so
`docker compose up -d` does not start it and an install without it behaves
exactly as it did before.

Evaluations only, for now. Raw ads, the queue, liveness and applyability are the
same shape and come next.

#### A clean run is three outcomes, not two

This is the part worth being exact about, because #37's acceptance criterion is
"a week with disagreements at zero" and that number has an obvious way of being
worthless:

| | |
|---|---|
| agreed | both stores answered and said the same thing |
| disagreed | both stores answered and did not |
| **not compared** | one of them could not answer |

A database nobody started, a container that stopped on Tuesday, a connection
string with a typo — every one produces zero disagreements, and zero
disagreements is what success looks like. `docs/checks.md` catalogues four
shipped bugs of this shape and this would have been the fifth.

So a run that compared nothing prints `NOTHING WAS COMPARED`, exits non-zero, and
never prints a reassuring number on its own. The denominator is on every line:
`filesystem 1340, store 1340, compared 1340, agreed 1340, disagreements 0`. A
profile with no evaluations is *not compared* rather than *agreed*.

#### What it catches, watched rather than assumed

Verified against a live Postgres by breaking the store three ways and checking
each was caught:

- a field that differs — reported with the field name and both values
- a row the filesystem has and the store does not
- **a row the store has and the filesystem does not**, which is what an importer
  bug produces and what a one-sided comparison never looks for

All three are in `server/test/dual-read.test.ts`, and CI runs them against a
throwaway Postgres service on every push. Without that the suite would cover only
the pure logic and print a visible `SKIP`, which is the honest half-measure — but
a comparison nobody has watched detect a disagreement is exactly what a week of
zeroes must not rest on.

#### The projection is rebuilt, not updated

`replaceEvaluations` deletes the profile's rows and rewrites them. Incremental
would be faster and would drift: an importer that misses a deletion leaves a role
in the store the filesystem no longer has, and the comparison then reports a
disagreement that is an artefact of the importer rather than of the migration.
Rebuilding is cheap while this is read-only, and it stops being an option at
step 5, which is the point at which the drift would matter.

### 5. Backups before anything irreplaceable moves

Issue #11 has no backup of the accounts, the profiles or the submission ledger
today. A database makes that harder rather than easier — `mongodump` or
`pg_dump` on a schedule, not `tar` — and it must exist before the ledger or the
operator-owned files move.

---

## The ordering objection, stated plainly

This proposes adding two stateful services to a host that is **currently
unreachable** (#2) and has **no backup of anything** (#11). Both should land
first. That is not process for its own sake: it is the difference between "the Pi
died and we restored it" and "the Pi died".
