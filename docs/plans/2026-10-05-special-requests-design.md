# Special requests: design

Approved in conversation on 5 October 2026. A page on the dashboard for job
searches that SEEK, Jora, Workforce Australia and the employer boards in
`employers.json` do not cover: "AI companies' own career pages in Sydney" was
the first. Danny types the request on the site; a Claude session fulfils it
later; the page shows what was found.

## What problem this solves

The sweep of 4-5 October 2026 ingested 301 roles from AI companies' career
pages, scored 111 and wrote 52 resumes. Its results existed only as files under
`sync/danny/` and a markdown report, so nothing on the site said *which* roles
came from that search, what was searched, or what could not be read. And there
was nowhere to ask for the next one except a chat.

## Scope

In:

- A request box and a list of requests on a new route, `#/requests`.
- Each fulfilled request shows a summary, the roles it found (joined live from
  their evaluations), a note per role where there is a catch, and the sources
  that could not be read, with links.
- A pipeline door that records a result, and refuses one that names a role this
  host never scored.
- Two MCP tools, so Claude Desktop can do a request the way Claude Code does.
- The 4-5 October sweep recorded as the first request.

Out, deliberately:

- **The server fetching pages for a request.** That is the server fetching any
  URL a signed-in user names, which needs a guard against requests into the
  LAN (private ranges, loopback, redirects) before it is safe. The Claude
  session ingests with `npm run ingest-url` on its own host, as it did on 4
  October.
- **Overnight fulfilment.** One request cost a large share of a week's usage,
  and an unattended search is harder to trust. Requests wait for a person.

## Data

Two kinds of file, split by owner, on the pattern `contacts/<id>.json` and
`contact-state.json` already use.

**`sync/<slug>/special-requests.json`: the requests. Dashboard-owned.**
Written only by the server. Added to `OPERATOR_FILES` in `scripts/sync-pi.mjs`
and to CLAUDE.md's Persistence list, because what somebody typed cannot be
regenerated.

```json
{
  "requests": [
    {
      "id": "r-20261004-ai-companies",
      "text": "AI companies' own career pages, roles in Sydney",
      "created_at": "2026-10-04T08:00:00.000Z",
      "withdrawn_at": null
    }
  ]
}
```

- `id` is `r-<yyyymmdd>-<slug of the first words>`, with `-2`, `-3` on a clash,
  and must match `^r-\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*$` (at most 80 characters).
  It is checked against that pattern wherever it is joined into a path, as
  `isSafeJobId` is for job ids, and an id failing it answers 404.
- `text` is 1-1000 characters, trimmed. Nothing else about the request is
  stored.
- Withdrawing sets `withdrawn_at`. It is allowed only while the request has no
  result, so a fulfilled request cannot vanish from under its results.

**`sync/<slug>/special-requests/<id>.json`: one result. Pipeline artefact.**
Written only by the pipeline door below. May be regenerated, and `sync-pi`
pushes it like any other artefact.

```json
{
  "request_id": "r-20261004-ai-companies",
  "completed_at": "2026-10-05T05:00:00.000Z",
  "completed_by": "skill",
  "summary": "Read 75 AI-company boards and Microsoft, Amazon and NVIDIA ...",
  "job_ids": ["amazon-software-development-graduate-aws-2027-s-a8e35d87"],
  "notes": { "amazon-...-2e7602cf": "Start window (Mar-Jun 2026) has passed" },
  "not_read": [
    { "source": "Google", "url": "https://www.google.com/about/careers/...", "reason": "page text carries a list of unrelated jobs" }
  ],
  "queued": 78
}
```

- `queued` is optional: roles ingested for the request but not yet scored.
- **Status is computed, never stored.** A request is *done* when its result file
  exists, *withdrawn* when `withdrawn_at` is set, and *pending* otherwise. There
  is no field that can disagree with the files.

## The door: `pipeline/src/special-request.ts`

```
npm run special-request -- --profile <slug> --pending          prints pending requests as JSON
npm run special-request -- --profile <slug> --request <id> <result.json>
```

Recording refuses, naming every problem, and writes nothing when:

- the request id is not in `special-requests.json`, or is withdrawn;
- any `job_ids` entry has no `sync/<slug>/jobs/<id>.json`, which keeps a request
  from linking to a role nobody scored;
- a `notes` key is not in `job_ids`;
- a `not_read` url is not `http:` or `https:`;
- `summary` is empty or over 2,000 characters.

It writes atomically (`atomic-write.ts`) and overwrites a previous result for
the same request, which is how a request is redone. It writes no prose about
the person. The roles' evaluations, resumes and letters went through their own
doors before this ran.

## Server

All routes use `resolveDirs`, so ownership is enforced there and nowhere else.
An unowned profile answers 404, and an impersonating admin is refused writes by
`requireAuth`, as on every other route.

| Route | Does |
|---|---|
| `GET /api/special-requests` | Requests newest first, each with its computed status and, when done, its result with every role joined from its evaluation: score, title, company, ad url, `resume_path` if a resume body exists, letter if a letter PDF exists, and the operator's status. A `job_id` whose evaluation has since gone is returned as `missing` rather than dropped. |
| `POST /api/special-requests` | `{ text }`, creates a pending request, 201 with it. 400 on empty or overlong text. |
| `DELETE /api/special-requests/:id` | Withdraws a pending request. 409 if it already has a result, 404 if unknown. |
| `POST /api/special-requests/:id/result` | Hands the body to `special-request.ts` and returns its verdict. 422 with the reasons verbatim on a refusal, as `POST /api/evaluations` does. |

The request file is written under a lock, by re-reading and writing atomically,
like the ledger, because two browser tabs can add at once.

## Dashboard

`#/requests`, a route named `requests`, and a "Special requests" entry in
`SideNav` below Jobs, with a badge for the number pending.

- **Request box.** A textarea with one line of explanation and an "Add request"
  button.
- **Request cards**, newest first, each showing the text, the date and a status
  badge. A pending card has "Withdraw".
- **A done card** shows the summary, then a table: score, company, the role
  linked to the ad, resume PDF, letter, and a link to the role on the board.
  Each role's note sits under its title, and unreadable sources are listed with
  their links. The number still queued is shown if present.

Built from the existing kit in `dashboard/src/ui/`. It passes
`design-lint.test.ts`: no arbitrary text sizes, no hex, no `window.confirm`.
Withdrawing confirms with the kit's dialog.

## MCP

Two tools in `mcp/seeker-mcp.mjs`:

- `seeker_special_requests` calls `GET /api/special-requests`. Its description
  says how a request is done: ingest roles with `npm run ingest-url` on the
  Claude host, score them with the seek-intelligence skill, land them through
  `seeker_write_evaluations` and `seeker_write_cover_letters`, then record the
  result.
- `seeker_record_special_request` calls `POST /api/special-requests/:id/result`.

## Documentation

- `docs/special-requests.md` sets out how to do a request end to end. It covers
  the lessons of 4-5 October: which page types read cleanly, comparing bodies
  against the ATS API before scoring, calling ingest-url without a shell, and
  checking `pdfinfo` after rendering.
- CLAUDE.md gets a short section and an entry in the Persistence list.

## Testing

- `pipeline/test/special-request.test.ts` covers each refusal, a good record,
  and a redo that overwrites.
- `server/test/special-requests.test.ts` covers create, list with status
  computed from files, withdraw before and after a result, 404 for another
  account's profile, and the request-id path guard.
- `dashboard/test/design-lint.test.ts` passes unchanged.
- A live check: start a local server against local `sync/`, record the 4
  October sweep as the first request, and look at the page in a browser.

## Deployment

Build and test locally. The Pi gets the page with `deploy-pi.mjs` once SSH
works again; it timed out on 4 October. The 4 October results are local and
reach the Pi with their roles through `sync-pi.mjs push`, which since 6ef8f05
(5 October 2026) adds only files the Pi lacks and replaces nothing. Never with
`--replace`, because the workstation's `sync/` is weeks behind the Pi's.
