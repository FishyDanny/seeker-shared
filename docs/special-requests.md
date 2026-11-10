# Special requests

A special request is a search the boards do not cover, typed on `#/requests`:
"AI companies' own career pages in Sydney", "fintech startups hiring
graduates". It waits as pending until a person asks their Claude to do it. The
design is in `docs/plans/2026-10-05-special-requests-design.md`; this page is
how to do one.

## Doing a request

1. **Read what is pending.**
   `npm run special-request -- --profile <slug> --pending`, or the
   `seeker_special_requests` MCP tool.

2. **Find the roles, reading structured data where it exists.** An employer's
   applicant tracking system publishes its board as JSON (Greenhouse, Lever,
   Ashby, SmartRecruiters, Workday; see `pipeline/src/extract/ats.ts`). Probe
   those with the repository's own adapters (`adapterFor(provider).list(slug)`)
   and filter to the location the request names. Large employers with their own
   systems have listing APIs too: amazon.jobs answers
   `search.json?loc_query=...&offset=N`, and Microsoft answers
   `apply.careers.microsoft.com/api/pcsx/search?domain=microsoft.com&location=...&start=N`
   (ten a page; it rate-limits after about five calls).

3. **Check each page type before ingesting it.** `ingest-url` reads JSON-LD
   first and page text second. Compare what it would read against the ATS API's
   own body for a few ads from the same site:
   - JSON-LD pages read cleanly: Ashby boards, NVIDIA's Workday, Microsoft.
   - Greenhouse job pages, SmartRecruiters and amazon.jobs read as page text
     plus a form or footer, which is acceptable.
   - **Do not ingest** a page whose text is mostly something else. As of October
     2026 that meant Cursor (an empty JavaScript shell), Databricks (site
     navigation) and Google careers (a list of unrelated jobs). Record those
     under `not_read` with a link instead. A wrong body passes every check
     downstream.

4. **Ingest one ad per call, with no shell in between.**
   `npm run ingest-url -- --profile <slug> --url <url> --company <name> --title <title>`.
   From a script, call `node pipeline/node_modules/tsx/dist/cli.mjs src/ingest-url.ts ...`
   with `shell: false`. On 4 October 2026 `spawnSync(..., { shell: true })`
   split every title at its first space and wrote 149 misnamed files. Check the
   written titles against the intended ones before going on.

5. **Run the normal chain.** `prefilter`, `dedupe`, then
   `work-list -- --model-scorer`. Score the request's ids from that list with
   the seek-intelligence skill and land them with `write-evaluations` and
   `write-cover-letters`. Every guardrail applies; a request changes nothing
   about how a role is scored or written.

6. **Render and check.** `npm run render -- --profile <slug> <id>` per resume,
   then `pdfinfo` on each PDF. The landing door's one-page estimate is looser
   than the renderer, so keep bullets under about 100 characters.

7. **Record the result.**
   `npm run special-request -- --profile <slug> --request <id> result.json`, or
   `seeker_record_special_request`:

   ```json
   {
     "summary": "What was searched and how, in a few plain sentences.",
     "job_ids": ["every scored role the search found"],
     "notes": { "<job id>": "a catch: internship for current students" },
     "not_read": [{ "source": "Google", "url": "https://...", "reason": "page lists unrelated jobs" }],
     "queued": 78
   }
   ```

   The door refuses a job id with no evaluation on that host, a `not_read` link
   that is not `http:` or `https:`, a note for a role not in `job_ids`, and an
   empty summary. It names every problem and writes nothing. Recording again
   replaces the previous result.

## Which host

**A request is done on the host that holds the profile's data.** One typed on
the live site lives on the Pi, so do it there: Claude Code on the Pi, with the
pipeline run through `docker compose run --rm -T pipeline npm run ...` as the
nightly does. Ingesting needs a shell on that host, because `write-evaluations`
refuses a job with no raw ad beside it.

Over MCP alone (Claude Desktop, or a workstation pointed at the Pi) a session
can read requests and record a result, but only for roles already scored on
the server. No MCP tool puts a new ad on the server yet. One wrapping the
existing `POST /api/raw`, the route the desktop app uses, would close that.

If a request is done on the workstation instead, as the first one was, its
results reach the Pi with `node scripts/sync-pi.mjs push --apply --profile <slug>`.
Since 5 October 2026 a push carries only files the Pi has never seen and
replaces nothing it holds (`scripts/sync-pi-plan.mjs`), so the request's new
`raw/`, `jobs/`, `resumes/` and `cover-letters/` files and both request files
go across, along with any other workstation-only files. If the Pi already has a
`special-requests.json`, push holds it back as operator-owned: add the request
on the live site's page instead, then record the result there. Do not pass
`--replace`: the workstation's `sync/` can be weeks behind the Pi's.

## Cost

The October sweep ingested 301 roles and scored 111. Scoring in one session,
with resume sections built from shared, record-faithful snippets, was far
cheaper than fanning out to subagents, one of which used about 365,000 tokens
on 15 roles before the weekly limit stopped all seven. Leave out-of-discipline
matches (data-centre trades, sales) queued and say how many, rather than
spending a week's usage scoring them.
