# Using your own Claude with Seeker

Two steps in the Seeker pipeline need judgement: scoring an ad against somebody's
verified experience, and writing a cover letter. Everything else — scraping,
pre-filtering, rendering, validating, planning an application form — is ordinary
code and needs no model at all.

The MCP server lets **your own Claude subscription** do those two steps. Nothing
is billed per run, no API key is stored anywhere, and the judgement happens on
your machine.

---

## Setting it up

Open **Setup** in the dashboard. The page generates the exact configuration with
your address and token already filled in. In outline:

**1. Create an access token.** It reaches only the profiles your account owns,
exactly as your browser session does. It is shown once and cannot be read back
afterwards — only replaced. There is no endpoint that returns it and none may be
added.

**2. Download `seeker-mcp.mjs`.** One file, no dependencies. Save it somewhere
permanent — the path goes into your Claude config, so a file in Downloads that
you tidy up later takes the integration with it.

**Node 18 or later.** The floor is exactly one thing: global `fetch`, which
arrived in Node 18. Nothing else in the file is newer — it imports only
`node:readline` and `node:process`, and uses no `structuredClone`, no
`AbortSignal.timeout` and no top-level await. Node 18 itself reached end of life
in April 2025, so **20 or later** is the sensible answer to "which should I
install".

```
node --version    # v18.0.0 or higher
```

Under Node 16 or earlier it fails at the first request with
`fetch is not defined`, which reads like a Seeker problem and is not one.

**3. Point Claude at it.**

The address below is a placeholder and will not work anywhere. **Use the command
the AI page prints**, which is generated from how you actually reach this
install — a tailnet name, a LAN address or a public hostname, depending on how it
is served, and only the running server knows which. It fills in the token too.

```
claude mcp add seeker \
  --env SEEKER_URL=https://seeker.example \
  --env SEEKER_TOKEN=seeker_pat_... \
  -- node /full/path/to/seeker-mcp.mjs
```

or, for Claude Desktop, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "seeker": {
      "command": "node",
      "args": ["/full/path/to/seeker-mcp.mjs"],
      "env": {
        "SEEKER_URL": "https://seeker.example",
        "SEEKER_TOKEN": "seeker_pat_..."
      }
    }
  }
}
```

Then ask Claude to score your queue.

### Where the two clients differ

They take the same server and disagree about almost everything around it. All of
this was learned the tedious way and belongs here rather than in a chat log.

| | Claude Code | Claude Desktop |
|---|---|---|
| Configured by | `claude mcp add`, from a terminal | editing `claude_desktop_config.json` by hand |
| Config lives | per project, per user or per local scope — `--scope` decides | one file, one place, all projects |
| Picks up a change | next `claude` session | only after **fully quitting** the app, not closing the window |
| Finds `node` | inherits your shell `PATH` | does **not** inherit it on macOS |
| Tells you it failed | prints the server's stderr | logs quietly to a file |

Two of those rows cause almost every failed setup.

**`command: "node"` on macOS Desktop.** The app is launched by the window server
rather than by your shell, so it never reads `.zshrc` and never sees a Node
installed by `nvm`, `asdf` or Homebrew on Apple Silicon. The symptom is a server
that simply does not appear, with nothing in the interface saying why. The fix is
an absolute path:

```json
"command": "/Users/you/.nvm/versions/node/v22.11.0/bin/node"
```

Run `which node` and paste what it prints. `/usr/local/bin/node` and
`/opt/homebrew/bin/node` are usually fine; anything under `.nvm` or `.asdf` never
is.

**Restarting Desktop properly.** Closing the window leaves it running. On macOS
it is Cmd-Q or *Quit* in the menu; on Windows it is *Quit* from the tray icon,
not the X. A config change that appears to have done nothing has usually just not
been read yet.

If it still does not appear, Desktop's log is the only place that says why —
`mcp-server-seeker.log`, under `~/Library/Logs/Claude/` on macOS and
`%APPDATA%\Claude\logs\` on Windows.

**Windows paths in JSON.** A backslash is an escape inside a JSON string, so a
path has to be either doubled or written with forward slashes. Node accepts
forward slashes on Windows, which makes that the easier advice:
`"C:/Users/you/seeker-mcp.mjs"`.

---

## Why it is one file with no dependencies

Because the people running it are friends with a laptop, not operators with a
package-manager habit. A downloaded file that runs under whatever Node they have
is the difference between somebody setting this up and somebody meaning to.

MCP over stdio is JSON-RPC 2.0 with newline framing and three methods that
matter, so the whole protocol surface fits in the file. It also means there is no
SDK version to drift, and nothing can quietly gain a transitive dependency that
reads the token out of the environment.

---

## The tools

| Tool | What it does |
|---|---|
| `seeker_profiles` | Which profiles this token can reach |
| `seeker_source_of_truth` | The profile's `USER.md`, verbatim |
| `seeker_setup_status` | What is still missing before documents can be generated |
| `seeker_last_night` | What the last run did and, when nothing was sent, the one reason why |
| `seeker_queue` | Ads that passed the pre-filter and are not scored yet, with bodies |
| `seeker_jobs` / `seeker_job` | Already-scored roles |
| `seeker_write_evaluations` | Land a batch of scored evaluations |
| `seeker_write_cover_letters` | Land a batch of letters |
| `seeker_validate` | Run the guardrail check over everything generated |
| `seeker_steps` | Which pipeline steps can be run from here |
| `seeker_run_step` | Run one of them — the scrapers, the pre-filter, the renderers, validate |
| `seeker_run_sequence` | Run a whole sequence in the right order: `find_jobs`, or `score_found` |
| `seeker_search_settings` | What this profile searches for: boards, location, tracks |
| `seeker_uploads` | Documents the person has uploaded, as text |
| `seeker_append_blocks` | Add achievement blocks to their `USER.md` |
| `seeker_special_requests` | Searches the person typed on the dashboard that no board covers, pending or done |
| `seeker_record_special_request` | Record what one found, naming only roles already scored on the server |
| `seeker_apply_limits` | The standing policy: the caps, the pause, the score floor |
| `seeker_set_apply_limits` | Change those limits — and nothing else. Refused over a token for now; see below |

`seeker_record_special_request` writes through `npm run special-request`, the
same door a shell on the host uses: a result naming a role the server never
scored is refused with every reason and nothing is written. No tool here puts a
new ad on the server, so a request whose roles are not scored yet is done from a
shell on that host (`docs/special-requests.md`).

Between them these cover a whole run: read the search settings, scrape, pre-filter,
read the queue, score it, write the letters, render, validate.

**Nothing here applies to a job, and nothing may be added that does.** Step 8 is
gated by a standing policy, an authorisation recorded against a specific plan, and
that plan's hash. A tool that spawned it would have none of the three, and
`server/test/mcp.smoke.mjs` asserts the runnable table contains no such step.

---

## Changing the limits, and why that is not the same as switching applying on

> **It does not work over a token at the moment.** `tokenRefused` in
> `server/src/auth.ts` refuses every write under `/api/settings` from a personal
> access token, and this connection authenticates with one, so
> `seeker_set_apply_limits` answers "An access token reaches your own profiles
> only" and writes nothing. Found on 10 October 2026; the smoke suite pins it.
> Whether a token should be allowed `PUT /api/settings/policy`, or the tool
> retired, is still to be decided. Until then, change the limits on the
> dashboard's settings page; `seeker_apply_limits` reads them as described.

`seeker_set_apply_limits` exists because the numbers in
`config/auto-apply-policy.json` are the ones somebody wants to move in the middle
of a conversation — "make it eight a day", "don't wait twenty-five minutes
between them" — and until 23 September 2026 the only way to move them was the
settings page. That left the person who had chosen to drive Seeker from their own
Claude with the one part of it they had to go and click.

It is the same power the settings page has, through the same function, and it is
worth stating why that does not weaken anything:

- **It cannot turn applying on.** `enabled` and the consent record are not fields
  on the tool and must not be added. Turning it on needs somebody to read what
  automatic applying means and type a phrase, and a tool that could do it from a
  chat would be that act performed by somebody who read four words. The server
  refuses it independently, so a hand-rolled client gains nothing either.
- **Everything it does write is a limit.** CLAUDE.md's guarantee about the policy
  is that every field in it can only ever *stop* an application. Raising a cap
  removes a stop; it does not cause an application that `enabled` was not already
  authorising. The bounds are the pipeline loader's own.
- **It moves `dailyCap` and `perBoardDailyCap` together.** The autopilot enforces
  `min(dailyCap, perBoardDailyCap.seek)`, so a tool that could raise only the
  first would raise the number on the settings page and change nothing about what
  is sent — a control that reads as raised beside a check elsewhere that quietly
  refuses. A caller that genuinely wants one board held lower names it.
- **The read side reports `effectiveDailyCap`**, which is that minimum. Quote
  that number, not `dailyCap`, when saying how many can still go out.

`dailyCap` is the total for the **day**, counted from the submission ledger. Eight
with five already sent leaves three, and saying "I've set it to eight" after
somebody asked for eight more is the kind of miscount that only shows up as a
night that stopped early.

---

## Appending to a Source of Truth

`seeker_append_blocks` is the one tool that writes to `USER.md`, and it is worth
being exact about what it can and cannot do.

**It only ever appends.** Every byte already in the file is still there, in the
same order, afterwards — checked in code, not trusted. You cannot edit a metric,
move a date, or remove a block with it. Those are the person's own to change, in
the file or through the settings page.

**It refuses on structure and cannot check truth.** A block with no
`### block:<id>` heading, an id already in the file, an id that is not lower
case, an empty body, anything over 64 KB. Whether the numbers in it are real is
not something any code here can see.

So the honesty of an appended block rests entirely on the person. **Show them the
exact text before you send it.** Where their document does not state something,
write `[PLACEHOLDER]` rather than a plausible value — that is this file format's
own word for "not settled", `npm run readiness` reports it, and an application
that needs it pauses rather than going out with a guess.

That last point is stricter than it sounds. `validate.ts` enforces "every number
in a generated resume appears in USER.md" by checking against this file. A figure
invented on the way in is therefore verified by construction from then on, and no
check in the repository can ever see it again.

---

## The write path is the whole point

`seeker_write_evaluations` and `seeker_write_cover_letters` do **not** write
files. They post a batch to the server, which hands it to
`pipeline/src/write-evaluations.ts` and `pipeline/src/write-cover-letters.ts` —
the same scripts a person runs by hand. Those enforce:

- the tailoring and cover-letter thresholds, **in both directions**
- that every number in a resume appears in `USER.md`
- guardrail 8 placement, so coursework cannot render under an employment heading
- the `sot_block_hashes` stamp, so staleness can be detected later
- the fixed list in `pipeline/src/ai-tells.ts`, which **refuses a batch** rather
  than editing it

There is deliberately no code path from MCP to `sync/<slug>/jobs/`. A model that
could write the file directly would be a model that could skip every one of those.

### A refusal is a fact, not an obstacle

When a batch is refused, the server returns **422** with the reason verbatim, and
nothing is written. The MCP server passes that back as a tool error so the model
reads it and writes the batch again.

**Nothing repairs a refused batch, and nothing may be added that does.** CLAUDE.md
records the reasoning for the prose case and it generalises: a repair pass runs
*after* every guardrail has already judged the content, which is precisely where
one must not run. If the refusal names a phrase from the AI-tells list, rewrite
the sentence — do not paraphrase around the check.

The status code carries the distinction: **422** means the batch was understood
and rejected on its merits; **500** means the server failed. The caller's next
move is different for each.

---

## What the token can and cannot do

Can: read and write the profiles its account owns, through the endpoints above.

Cannot:

- reach any other account's profile — the same `resolveDirs` ownership check as a
  browser session, returning 404
- change the account's password (that needs a signed-in browser session, so a
  leaked token is revocable access rather than account takeover)
- create another token
- administer accounts

Mint and revoke tokens on the **AI** page at any time. A password reset deliberately does *not*
revoke tokens: resetting is an administrator helping somebody back in, and
silently breaking their Claude setup as a side effect would be a surprise.
Removing a token is its own act.

---

## The alternative: an API key

If you would rather not run the MCP server, set an Anthropic API key in
**Settings**. That bills to your own account per run. The key is written and never
read back; the page reports only that one is present and which source is in force.

Without either, everything still works except scoring and cover letters.
`pipeline/src/score.ts` is a deterministic scorer that quotes blocks rather than
writing about them, so the pipeline degrades rather than stops.

There is **no deterministic cover letter**, deliberately. See CLAUDE.md: turning a
resume bullet into prose means writing sentences about somebody's experience, and
being structurally incapable of that is the whole reason the unattended paths are
safe to leave running.
