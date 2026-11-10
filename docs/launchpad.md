# The launchpad, and friends on the shared AI

`#/launchpad` is one page with a button for each part of the job search (Find
jobs, Score them, Make the PDFs, Apply) and one that runs them all
(Complete workflow). It is first in the sidebar, and the desktop app opens on it.

It exists for people who were handed an account on this install. They should
not need to know that finding jobs is five board sweeps, that scoring is a
separate step, or that a letter needs rendering before it can be attached.

---

## Where each button runs

| Button | In the Seeker app | In a web browser |
|---|---|---|
| Find jobs | this computer (`site:search` → `runOnce({ then: null })`) | the server (`gather`) |
| Score them | the server (`score_found`) | the server (`score_found`) |
| Make the PDFs | the server (`tailor`: renders only) | the server (`tailor`: renders only) |
| Apply | this computer (`site:apply` → `applyOnce`), after the native dialog | not offered: links to the app |
| Complete workflow | search here → `after_gathering` on the server, waited for → dialog → apply here | the server (`everything`), no apply |

This is the split `docs/desktop.md` already draws: **the app gathers and
applies, and the server judges and writes.** Scoring and tailoring always run on
the Pi, because that is where the record is, where the guardrails run, and where
the key is.

## "Use my key" means the key never leaves the Pi

Friends run scoring and tailoring on the operator's model without holding the
key. The key stays in the Pi's `.env` (`OPENAI_API_KEY`, and optionally
`SEEKER_OPENAI_MODEL`). The app on a friend's laptop holds only a personal
access token for its own account, and every AI step it triggers runs on the
server:

- scoring and the tailored resume: `score.ts`, which delegates to `ai-score.ts`
- letters: not from a launchpad button. Since 22 October 2026 no sequence
  writes letters (final review A, finding 7): the letters for the roles the
  autopilot sends are written by `ai-score.ts --prepare`, from research, inside
  the day's ceiling, and a role's own page can write that role's letter or make
  its whole application. `write_letters` left `RUNNABLE` on 22 October 2026
  (re-review N2): a role's page writes one letter itself, and only where
  "Make my application" cannot run.
- drafting entries from an uploaded document: `draft-blocks.ts`

**No endpoint forwards arbitrary prompts to the key, and none may be added.** A
proxy would give every token holder unlimited spend on somebody else's account,
and would let prose about a person be written outside `land/evaluations.ts` and
`land/cover-letters.ts`. Mail sorting on a laptop therefore still needs that
laptop's own AI, and the app says so when it has none.

Only one model-spending run per profile runs from the web at a time: the
run routes answer 409 `model_busy` otherwise. That lock does not cover the
nightly or the apply-cycle timers, which run in the pipeline container. A button
pressed while a timer is scoring the same profile can still pay twice for some
roles.

The launchpad says which AI will answer before anybody presses a button that
uses it. In `claude-code` mode, or with no key and no router, Score gives
keyword estimates. Estimates earn no resume, no letter
and no plan (see CLAUDE.md), so a button that hid this would let people spend a
night on estimates without knowing.

## Charging later: the usage record

Every model response is one line in `sync/<slug>/ai-usage.jsonl`, written by
`pipeline/src/ai/usage.ts`:

```json
{"at":"2026-09-29","profile":"alex","step":"score","route":"api-key","model":"gpt-4.1","prompt_tokens":5210,"completion_tokens":880,"ok":true}
```

- **Tokens are the record; dollars are an estimate.** `server/src/usage.ts`
  prices them when they are read, from a built-in table of published prices.
  `config/usage-prices.json` overrides it, keyed by model name (a dated
  snapshot such as `gpt-4.1-2025-04-14` is priced as its model; any other
  variant is unpriced), in USD per million tokens:
  `{ "gpt-4.1": { "input": 2.0, "output": 8.0 } }`.
- **Unmeasured is not free.** A response with no token counts, or a model with
  no price, is counted as *unpriced* beside the total. The local router is
  priced at zero because it costs nothing, whether or not it reported counts.
- **Retries count.** Each HTTP response is a line, because each was paid for.
- **The day, not the moment.** The privacy notice and the admin page both say
  Seeker records no activity times, and a timestamp per call would be one.
- **Per profile, not per account.** Two accounts can share a profile, and
  summing per account would bill it twice. The admin page lists the owners
  beside each profile.
- **Held back from `sync-pi.mjs`** (`HOST_LOCAL_FILES`). Each host records its
  own calls, and a push would replace the receiving host's record of the calls
  it made.

**Admin → AI usage by profile** shows this month's estimate, request count,
unpriced count and all-time total. Each friend sees their own month at the foot
of the launchpad. `GET /api/usage` and `GET /api/admin/usage` return the same
figures as JSON.

## The warning banner

`server/src/completeness.ts` reduces the readiness report to *empty*, *thin* or
*good*, and `ProfileInfoBanner` shows it on the launchpad, the board and the
Profile page for as long as it is true. It cannot be dismissed.

**It measures the record, not the uploads.** Nothing generated may quote an
upload, so ten documents and no entries added from them is still an empty
profile, and the banner says exactly that. It turns good at three placeable
entries (`GOOD_ENTRY_COUNT`), with no blocker and at least half the form
answers filled in. Below three, a resume has nothing to choose between.

## More ways in

The Profile page takes:

- **PDF, text and markdown**, as before.
- **Word (.docx).** Converted to text on upload by `server/src/intake.ts` and
  stored as `<name>-from-word.txt`, so every reader of an upload
  (`draft-blocks.ts`, triage, MCP) keeps knowing three formats. An old `.doc` is
  refused, with instructions to save it again.
- **A Google Drive or Google Docs link**, shared as *Anyone with the link can
  view*. It is fetched once, when the link is added, and stored like a file.
  Only Google's document hosts are fetched, every redirect is checked before it
  is followed, the body is capped while it streams, and a sign-in page is
  reported as "not shared", naming the setting to change.
- **A typed note**, stored as `note-<title>.txt`.

All of them are *transcribed from, never generated from*, the same rule as any
upload (`server/src/uploads.ts`).

## The app's Apply button used to have nothing to apply to

The autopilot reads candidates from local disk: `jobs/`, `raw/`, `resumes/`
and `cover-letters/`. Evaluations are written on the server, and nothing ever
copied them to a laptop, so the app's Apply always found nothing eligible. That
reads exactly like a night when nothing cleared the bar.

`GET /api/worker/apply-bundle` now returns everything the autopilot needs for
roles at or above the profile's `minScore`: the evaluation, the ad, the listings
dedupe grouped with it, the letter, the operator's letter edits, the answer
bank, and the queue, applyability and liveness files. `pullApplyBundle` in
`desktop/src/core/runner.ts` writes these into the app's data directory before
every apply, and replaces the directories whole. It is a working copy, never a
record, and nothing flows back.

Two more things stood between the app and a sent application, and both are
fixed:

- **Ownership.** The autopilot refuses a profile that no account owns, and
  used to check `config/users.json`, which a laptop does not have. So it exited
  3 every time. As a worker, it now asks the server (`isOwnedPerServer`).
- **The loop back.** Pulled ads sit in `raw/`, and a search pushes `raw/` to
  the server. `write-raw.ts` now leaves an id it already holds alone, so they
  are not re-stamped as new, and nor are the app's own older finds.

Verified against a local server with a throwaway profile: the bundle is written,
the autopilot's own `readCandidates` sees the role with its SEEK URL and resume,
and `apply.ts --autopilot --dry-run` gets past ownership and stops at "not
signed in to SEEK". Everything after a real SEEK sign-in (reading the form,
authorising the plan, sending) has not been run from a laptop yet.

## Onboarding a friend

1. Give them an account: registration if `SEEKER_OPEN_REGISTRATION` is on, or
   `npm run user -- add` on the Pi. Either way a profile is scaffolded.
2. They download the app from `#/download`, sign in, and the app opens on the
   launchpad.
3. The banner tells them to add documents. They draft entries from each one
   and add the ones that are right.
4. They set what to search for on the Profile page, then press **Run
   everything**.
5. Applying stays off until they turn it on in Settings, which asks them to
   agree and type a phrase. Nothing on the launchpad can turn it on.
