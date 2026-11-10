# The Claude CLI route

23 October 2026. The design is `docs/superpowers/specs/2026-10-23-claude-cli-route-design.md`;
this is how it works and how to run it.

## Why it exists

OpenAI has refused Danny's API key since 22 October 2026 (401 `invalid_api_key`
on every endpoint), and he chose not to restore it. He chose his Claude
subscription (Max 5x) for the work that writes about him: scoring, researching
an employer, writing the resume and the letter, and the review. Mail labelling
and reply-reading stay on free models through the router this install runs
(omniroute), by his choice, and the router is the last resort for a step the
subscription is not configured for.

## What the terms decide

- **Not allowed:** routing a consumer subscription through a third-party proxy,
  or through a tool that stores its token. So the subscription never goes behind
  omniroute (there is no `cc/` provider, and none may be added), and Seeker never
  holds the token.
- **Allowed:** the unmodified official `claude` CLI on Danny's own machine,
  headless (`claude -p`), signed in with his plan or with the one-year token
  `claude setup-token` prints, held in `CLAUDE_CODE_OAUTH_TOKEN`. Anthropic
  documents this for scripts.
- **His only:** friends' profiles on this install never use it.

## Setting it up

1. Danny runs `claude setup-token` on a machine where he can sign in, and puts
   the token in the Pi's `.env` (the one compose reads, beside the other keys):

   ```
   CLAUDE_CODE_OAUTH_TOKEN=<the token setup-token printed>
   ```

   Nothing in Seeker writes, prints, logs or stores it. Compose hands it to both
   containers' environments (`docker-compose.yml`), where the CLI reads it.

2. `config/seeker.json` names the profiles and the steps:

   ```json
   "claudeCliProfiles": ["danny"],
   "claudeCli": { "score": "sonnet", "research": "sonnet", "write": "opus", "review": "opus" }
   ```

   Each step is `sonnet`, `opus`, `haiku` or absent, or since 23 October 2026 a
   model and an effort, `{ "model": "haiku", "effort": "medium" }` (see
   [A model and an effort for each step](#a-model-and-an-effort-for-each-step)).
   A model that is none of the three is read as absent, so a typo leaves that
   step on the route it had rather than failing every call. An absent or empty
   `claudeCliProfiles` means nobody.

3. Optionally, the router's model for judgement (`.env`):

   ```
   SEEKER_ROUTER_JUDGE_MODEL=seeker-judge
   ```

   Used for router scoring, letters and anything the judgement fallback hands
   the router. Empty means `SEEKER_FALLBACK_AI_MODEL`, which labelling and
   reply-reading keep using.

4. Rebuild both images (`Dockerfile`, `Dockerfile.pipeline`): each installs
   `@anthropic-ai/claude-code@2.1.296`. The app image needs it because it spawns
   `make-application` (the role page's button) and the letter button. The pin
   was 2.1.289 until 23 October 2026, and moved because `haiku` names Haiku 5.5
   only from 2.1.293. Then run the probe below inside the pipeline container.

## A model and an effort for each step

Added 23 October 2026 (`docs/superpowers/specs/2026-10-23-claude-cli-effort-design.md`).
Danny asked for the Pi's runs to use Haiku and Sonnet on his subscription, with
the reasoning effort set per step, to balance the usage limit against quality.
The session and weekly limits are shared by every model and by his own
interactive use, and Opus and Sonnet each have a limit of their own too, so the
Pi stays off Opus and leaves it for his own sessions.

**The steps.** `score`, `research`, `write`, `rewrite`, `answer` and `review`.
They choose a model and an effort and nothing else: the usage record's labels
(`research`, `write`, `review` and so on) and the daily ceiling's accounting are
unchanged.

- `rewrite` is the writer's call made by `rewriteFailingDocuments`, whoever asked
  for it: `--rewrite-failing`, the reviewer's revision, and prepare's rewrite of
  documents the autopilot would not send. `--rewrite-failing` on its own is the
  rewrite step.
- `answer` is the why-this-role answer (`writeAnswerStep`).
- Every other writer call (notes, a first resume, a letter) is `write`.
- A `rewrite` or an `answer` with no setting of its own takes `write`'s. Any other
  step left out keeps the route it had. Where the CLI sets neither, the writer
  answers as before.

**The effort.** One of `low`, `medium`, `high`, `xhigh` or `max`, passed as
`--effort <level>`. Haiku, Sonnet and Opus 5.5 take all five, and thinking
cannot be switched off on Haiku. An effort that is none of the five is no
effort: the step still runs, at the CLI's default, and nothing passes
`--effort`. A step written as an alias has no effort either, so the Pi's file of
23 October reads exactly as it did.

**The arrangement**, to be set on the Pi after the measurement below:

| Step | Model | Effort |
|---|---|---|
| score | haiku (if the measurement holds; else sonnet at low) | medium |
| research | sonnet | medium |
| write (resume, letter) | sonnet | medium |
| rewrite (a revision the reviewer asked for) | haiku | medium |
| answer (the why-this-role answer) | haiku | low |
| review | sonnet | high |

```json
"claudeCliProfiles": ["danny"],
"claudeCli": {
  "score": { "model": "haiku", "effort": "medium" },
  "research": { "model": "sonnet", "effort": "medium" },
  "write": { "model": "sonnet", "effort": "medium" },
  "rewrite": { "model": "haiku", "effort": "medium" },
  "answer": { "model": "haiku", "effort": "low" },
  "review": { "model": "sonnet", "effort": "high" }
}
```

Measured volume on the Pi, 14 to 23 October 2026: about 40 to 80 scoring calls
a day (the fallback's scope, chosen fields, at most 40 a run then; 100 on this
route since 26 October 2026, early-career titles first) and about 50 to
70 calls preparing at most eight roles. Scoring is the only step with volume,
which is why it is the one measured before it moves to Haiku.

**The instrument names the effort.** With an effort set, `scored_by`,
`written_by`, `resume_written_by`, research's `researched_by`, the reviewer and
the usage record's `model` read `claude-cli:<model>@<effort>`, for example
`claude-cli:claude-haiku-5-5@medium`. Two efforts are two instruments: CLAUDE.md
requires the producer of a score to be recoverable. Every reader of the
`claude-cli` family takes the suffix: the autopilot's `requireScoredBy` matches
the family before the first colon, `isEstimate` on both sides reads it as a
model's score, the AI page's coverage reads the object form, the badge beside a
score names the effort, and `review-docs --reviewer` accepts the `@`. A policy
that names an exact instrument, rather than the family, has to name the effort
too.

### The measurement before Haiku scores

```
npm run score:ai -- --profile danny --compare-score haiku@medium,sonnet@low --limit 30
```

- It takes the most recent roles that already carry a score from the key era
  (`api-key:gpt-5.5` and `skill` first, then any other `api-key:` score), in the
  fields the policy sends and with their ad on disk, up to the limit (30 when
  none is given). Never an estimate, a router score or a CLI score.
- It asks each named instrument, `<model>` or `<model>@<effort>`, for a score of
  each role through the route's own scoring request, word for word
  (`askForScore`), one role at a time, every instrument in turn.
- It writes nothing but the usage record: no evaluation, no resume, nothing
  under `jobs/`, `resumes/`, `cover-letters/`, `research-notes/` or
  `form-answers/`. Each call is a line of `ai-usage.jsonl` with step
  `calibration`, at no cost.
- It prints each role's recorded score beside each instrument's. Then a table
  per instrument: how many it answered; then, over the roles every instrument
  answered, the mean absolute difference from the recorded score, how many land
  on the same side of the tailoring threshold (60 on the Pi), and how many cross
  it upward and downward; then the mean tokens in and out and the wall time. A
  role one instrument gave no score for, or that Claude's usage limit cut
  partway, is named as left out of every comparison, so two tables are never
  means over two different sets of roles.
- Then the instruments against each other, each pair over the same roles: the
  mean absolute difference between them, and how often both land on the same
  side of 60.
- It refuses, asking nothing, a profile not on `claudeCliProfiles` and an
  instrument it cannot read. The flag in any form is the measurement,
  `--compare-score=haiku@medium` included; with no instrument after it (the
  flag alone, an empty `=`, or another flag where its value should be) it is
  refused before the lock, exits 1 and says so, and is never read as an
  ordinary scoring run. It is not left to a Claude Code session on duty,
  because it lands no score. It stops cleanly on Claude's usage limit,
  printing what it measured. `--dry-run` lists the roles it would ask about and
  asks nothing.
- It holds the model-run lock for its whole run: about 30 roles, two
  instruments, 20 to 60 seconds a call, and up to six minutes a call on a
  timeout. While it runs, an apply cycle's `--prepare` exits 4, a Claude Code
  sitting stands aside, and it draws on the same session and weekly limits as
  Danny's own use. Run it outside the apply cycles at 13:00, 16:00, 19:00 and
  22:00.

**Reading it.** The recorded scores were made weeks ago, under older outcome
lessons (a lesson can cap a score at 45), an older scoring request and an older
USER.md, so the difference from them mixes the instrument with that drift: a
role recorded at 64 that today's lessons cap reads as Haiku crossing 60
downward, whatever Haiku did. The two Claude instruments are asked the same
request today, so their agreement with each other is the cleaner signal, and
Sonnet at low is the control Haiku is read against.

Run it on the Pi, inside the pipeline container, after the image with 2.1.296 is
built and the probe below passes. If Haiku at medium agrees closely with Sonnet
at low (a small mean difference between them, and the same side of 60 for
nearly every role), set `score` to it; otherwise set `score` to Sonnet at low.

## How a call is made

`pipeline/src/ai/claude-cli.ts`. The CLI is spawned with no shell, every argument
its own argv entry, and the prompt written to stdin, in its own directory under
the system's temporary directory (never under the repository, so this
repository's CLAUDE.md is not read into a judgement).

The child's environment holds only the variables `CHILD_ENV_NAMES` names: what
it needs to start (`PATH`, `HOME`, the temporary directories, and on Windows
the few it needs to start Node), the language and time zone, the certificate
variables, and `CLAUDE_CODE_OAUTH_TOKEN`. Everything else is withheld: this
install's own secrets (`SEEKER_SERVICE_TOKEN`, the backup passphrase, a provider
key), `ANTHROPIC_API_KEY` (which would bill an API account instead of the plan),
`ANTHROPIC_BASE_URL` and the proxy variables (which would send the subscription
somewhere else), and the switches that move it to another cloud or model. A
variable added to the host later is withheld until somebody names it there.
`DISABLE_AUTOUPDATER=1` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` are set
on every child whatever the host holds, and on both compose services: the image
pins the version whose flags were checked, and a CLI that updated itself in a
container that runs for weeks would move that pin unseen.

A JSON call (scoring, notes, resume, letter, why-this-role answer, review):

```
claude -p --output-format json --model <alias> [--effort <level>] --max-turns 2 \
  --system-prompt <system> --tools "" \
  --disallowedTools WebFetch,Bash,Read,Edit,Write,Glob,Grep \
  --restricted --strict-mcp-config --no-session-persistence
```

Research:

```
claude -p --output-format json --model <alias> [--effort <level>] --max-turns 16 \
  --system-prompt <system> --tools WebSearch \
  --allowedTools WebSearch --permission-prompts none \
  --disallowedTools WebFetch,Bash,Read,Edit,Write,Glob,Grep \
  --restricted --strict-mcp-config --no-session-persistence
```

**WebFetch is never allowed, and every call denies it by name** (an automated
security review, 23 October 2026). WebFetch fetches from inside this host's
network: a page or a search result carrying a prompt could steer it at
`http://omniroute:20128`, the dashboard on 8082, the LAN or a link-local
metadata address. WebSearch runs on Anthropic's side. The only thing that reads
a page is Seeker's own guarded fetch, which refuses private addresses and checks
every redirect hop.

A JSON call has six minutes and research ten; past that the child is killed
and the role waits for the next run.

The CLI's JSON is the whole of stdout when that is one object, else the last
line of stdout that is one, so a notice printed before it costs nothing. The
answer is `result`, and on this route the JSON object in it is cut out of any
prose or fence around it and otherwise kept exactly as the model wrote it
(`pipeline/src/ai/json-object.ts`). Nothing inside the object is repaired, and
every caller checks its shape as it checks a provider's. That is wider than a
provider's answer gets (`parseJsonAnswer` takes off a fence and nothing else),
because nothing asks the CLI for JSON but the request's own words, and Claude
closes a turn that searched with a sentence before the object.

An answer holding two objects is read as no answer: that role's `unparseable`.
Taking either would be a guess, and taking the last turned a reviewer's
`revise`, followed by an example of what an approval would look like, into an
approval of the resume it had just flagged. A closed brace span that does not
parse is never searched inside; only one never closed (a stray brace in the
prose) is.

These flags were checked against 2.1.289 on the workstation on 23 October 2026,
by the CLI accepting them, and its help lists `--effort <level>` with the five
levels (low, medium, high, xhigh, max). The images pin 2.1.296, which has not
been run here, so the probe is how the pin is checked. A real answer could not
be checked on the workstation: its sign-in had expired. After
`claude setup-token`, and after every move of the pin, probe both shapes once,
from an empty directory, with an effort on the first:

```
echo 'Return {"ok": true}.' | claude -p --output-format json --model haiku --effort low --max-turns 2 \
  --system-prompt "Answer with one JSON object." --tools "" \
  --disallowedTools WebFetch,Bash,Read,Edit,Write,Glob,Grep \
  --restricted --strict-mcp-config --no-session-persistence

echo 'Employer: Atlassian' | claude -p --output-format json --model sonnet --max-turns 16 \
  --system-prompt "Find one recent fact about this employer on its own site, with a URL." \
  --tools WebSearch --allowedTools WebSearch --permission-prompts none \
  --disallowedTools WebFetch,Bash,Read,Edit,Write,Glob,Grep \
  --restricted --strict-mcp-config --no-session-persistence
```

Both should print `"is_error":false` and a `result`.

## Which route answers

For a step of a run, in this order (`runAiScoring` in `pipeline/src/ai-score.ts`):

1. **The Claude Code session on duty.** With `judgementBy: claude-code` and a
   sitting within `judgementFallbackMinutes`, scoring, letters and the review
   spend nothing, CLI or not. Two instruments scoring one board is the mixing
   CLAUDE.md forbids. `--prepare` is never stopped here, as before.
2. **The CLI**, where `claudeCli` sets the step and the profile is on
   `claudeCliProfiles` (`claudeCliRoute`, the one resolver, checks both).
3. **The existing fallback** (`judgementFallbackTo`, `judgementFallbackMinutes`)
   or the provider route, as before.

Within a run each step is resolved on its own: research, writing and the review
each take the CLI where it is configured, and otherwise what they had before (the
key's writer, the key's reviewer). When a run's own route is the CLI and writing
is not configured for it, the key writes if there is one, and otherwise the CLI
that answers the run does; `written_by` says which.

A host prepares a profile's documents just in time when something researches and
writes for it (`preparingRoute` in `pipeline/src/model-route.ts`): the CLI where
configured, else a provider key. The prepare step, the autopilot's freshness
gate (`apply.ts`), `validate.ts`, `make-application` and the server's button
(`providerRouteKind`, `serverPreparesJustInTime`) all ask that one rule.

The AI page, the launchpad and the setup guide say Claude through the CLI is in
force for a profile it scores for (`in_force: "claude-cli"`, `readJudgement(slug)`
in `server/src/settings.ts`), and the run record counts that profile's scoring
step as one that reaches a model (`scoringReachesAModel` in
`pipeline/src/run-steps.ts`). Both are a profile's answer: read for the host, with
no profile, neither says it. The pages say it only where the server's
environment holds `CLAUDE_CODE_OAUTH_TOKEN` (checked for presence, never read
back): set up with no sign-in, they say the CLI is not answering and name what
answers instead.

## Research

One CLI call with WebSearch alone, asked for the same list the provider's
structuring call returns: each fact's page, a claim, a quote copied from the
page, and its date. Then every fact goes through Seeker's own checks, unchanged
(`research/employer-facts.ts`): a page that is not the employer's is dropped
before it is fetched; a claim in the first person, or one stating a figure its
quote does not, is dropped; and the quote must be found on the page by this
install's guarded fetch (robots.txt, every redirect hop, no private addresses),
or the fact is dropped by name. A page the CLI names on an internal address (the
router, a metadata address, a LAN host, or a public page that redirects to one)
is never read. Since the CLI only searches, its quotes come from what the search
showed of each page, and a quote that is not on the page itself is dropped. The
CLI returns no citation annotations, so the
provider route's "a page the search cited" check has nothing to compare against
here and is not counted as a check; the page rules and the quote do the
verifying. Nothing about the person is ever researched.

## What is recorded

- `scored_by`, `written_by`, `resume_written_by` and research `researched_by`
  read `claude-cli:<model>`, or `claude-cli:<model>@<effort>` where the step sets
  an effort; a review approval's `reviewer` reads `model:claude-cli:<model>`
  (with the effort the same way), and it counts as a model's approval. The
  model is the one the CLI's `modelUsage` says answered (`claude-opus-...`), so
  moving the pinned CLI to a newer model shows in the record; where it names
  none, the alias asked for (`opus`) is recorded instead.
- The autopilot's default `requireScoredBy` accepts the `claude-cli` family. A
  list written in `config/auto-apply-policy.json` is kept as written: if the
  Pi's policy names the families explicitly, add `"claude-cli"` to it, or every
  role the CLI scores is counted as `wrong_scorer` and not sent.
- Every call is a line in `sync/<slug>/ai-usage.jsonl`: `route: "claude-cli"`,
  the model that answered (else the alias) with `@<effort>` where one is set,
  `cost_usd: 0`, the CLI's token
  counts (input includes cached reads), its
  search count for research, under the step in force. The daily ceiling on
  research and writing counts it as nothing, is not asked before it, and its
  figures are not read for a prepare run that spends no dollars.

## Limits

- **Claude's usage limit** (the CLI's limit message, or a 429) is its own
  problem, `usage_limit`. It stops the run cleanly: one line saying so, the
  roles wait for the next run, and the run exits 0, as the ceiling's stop does.
  It is read from the CLI's own signals only: a non-zero exit, `is_error`, an
  error subtype, plain text with no JSON of the CLI's around it, or a short
  `result` with no JSON in it that the model wrote nothing towards (no output
  tokens), which earlier CLIs printed for the limit on an exit of 0. Never from
  the model's own words: an advertisement or an employer's page can make the
  model say "usage limit reached", and a run that stopped on that would be
  stopped by whoever wrote the ad. Such an answer is that role's unreadable
  answer, and an answer that only mentions a usage limit is still an answer.
- **Reading the answer is bounded.** An answer over 200,000 characters is not
  searched for JSON, the search stops after 2,000 brace spans or four million
  characters read, and it keeps its own list rather than calling itself, so no
  answer can overflow the stack. Giving up, or anything that throws while
  reading, is that role's unreadable answer; the run goes on.
- **Accepted residual: an advertisement can still steer timeouts into the
  breaker.** Three adjacent ads that each make the model write past the
  six-minute timeout trip the outage stop, and the next run stops at the same
  three until they age out; it costs a delay, never a wrong send, and needs
  three hostile ads in a row (re-review Minor 1, accepted 23 October 2026).
- **A CLI that cannot answer on this host** (not installed, not signed in) is
  `cli_failed`. It stops the run, since every later call would fail the same
  way, and the run exits 1, because somebody has to fix it. Not signed in says
  to run `claude setup-token` and set `CLAUDE_CODE_OAUTH_TOKEN`.
- **One role's failed call costs that role, not the run.** A transient error on
  Anthropic's side (a 5xx, "Overloaded") and an exit the CLI does not explain
  are `provider_error`, as on the key's route: that role waits and the run goes
  on. A request the API refused (a 4xx other than 429, a prompt too long for
  the model) is `request_refused`: that role's failure, recorded in
  `prepare-attempts.json` (or as no verdict for the review) so it is not asked
  again today, and the run goes on. Nothing more is asked for that role in the
  run: the resume, letter and why-this-role loops that ask again after an
  unusable answer stop at a refusal, a refused resume ends its role before its
  letter is asked for, and a revision the reviewer asked for that is refused
  ends the review there. The review records that as refused, for the day
  (`refused_on` in `document-review-attempts.json`), and not as a rewrite the
  door refused.
- **Three roles in a row refused fail the run** (`cli_failed`, exit 1), naming
  the status ("the Claude CLI's requests for 3 roles in a row were refused (the
  last: status 404: ...)"). The count is of roles, not calls (the
  coordinator's ruling of 23 October 2026): each loop names the role it works
  on, a role that ends because a request for it was refused adds one whatever
  step was refused, and only a role that ends without a refusal starts the
  count again. An answer to one of the role's earlier calls does not, so a
  refused letter after answered research and a resume still counts. A role
  that asked Claude nothing neither counts nor starts the count again. One
  refused advertisement costs one role a day; the same refusal for every role
  (an alias that resolves to a retired model, a parameter the API no longer
  takes) is this host's fault and must not read as a night with nothing to
  send. A 429 and the limit's own signals keep their clean stop.
- **A timeout** kills the child; the role waits, as for a provider that did not
  answer. The timeouts (six minutes a JSON call, ten for research) are longer
  than the key's three, and prepare's run budget is checked between roles, so
  one role on the CLI can run well past it.
- **Three calls in a row that Claude did not answer stop the run**: a timeout,
  a 5xx or "Overloaded", or an exit it did not explain, each counts; any answer
  starts the count again. Without the stop an incident would spend a whole
  cycle's time on roles that all wait anyway. The run says so in one line and
  asks nothing more of Claude. Which stop depends on what the three were:
  - **with a timeout, a 5xx or "Overloaded" among them** it is an outage on
    Anthropic's side (`claude_unavailable`): "Claude did not answer 3 times in a
    row ...; N role(s) wait for the next run", and the run exits 0;
  - **with nothing but exits the CLI did not explain** it is the CLI failing on
    this host (`cli_failed`): "the Claude CLI failed on this host 3 times in a
    row (the last: it exited N)", and the run exits 1, so a broken install never
    reads as a quiet night.
- **On the workstation** `~/.claude/CLAUDE.md` is still read by `claude -p`:
  the run's own directory keeps this repository's out, and `--restricted`
  ignores settings files, not memory files. The Pi's containers have none.
- Prepare's per-day and per-role bounds are unchanged. A fallback score is still
  narrowed to the fields the policy sends: the subscription has a limit too.

## What it does not change

The doors, the guardrails and the autopilot's gates; how sittings land; the
`claude -p` workers in `pi-skill-apply.sh`, which are the session's own route.
No endpoint forwards a prompt to the CLI.

Those workers run on Danny's subscription too, so since 23 October 2026
`pi-skill-apply.sh` runs only for a profile that an account owns AND
`claudeCliProfiles` lists, read from `config/seeker.json` by the pipeline's
rule. Anthropic's terms forbid routing a Max plan's requests on behalf of other
users. An absent or empty list runs it for no profile, in one line naming that
reason, and exits 0, before any container is started; a `config/seeker.json`
that cannot be read or parsed fails, saying so, and a list naming nobody who is
owned fails. A slug given on its command line narrows the set and never widens
it.
