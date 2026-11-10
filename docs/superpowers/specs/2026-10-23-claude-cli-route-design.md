# The Claude CLI route: judgement and preparing on Danny's Claude subscription

23 October 2026. Branch `claude-cli-route`, from main 8e89cd9.

## Why

OpenAI has rejected Danny's API key since 11:19 on 22 October, with 401 `invalid_api_key` on every endpoint. Danny decided not to restore it.

- **Claude for judgement and writing.** He chose to run scoring, research, letters, resumes and the review on his Claude subscription, which is Max 5x.
- **OmniRoute for labelling, and as a last resort.** Mail labelling runs on free models through OmniRoute. OmniRoute is also "the final fallback ... when we aren't using the claude subscription".
- **Quality over sends.** He leans to quality even if that means fewer sends.

## The terms decide the transport

Research of 23 October (scratchpad `omniroute-research.md`) found two things:

- **Not allowed:** Anthropic's usage policy and its Claude Code legal page forbid routing a consumer subscription through a third-party proxy, or through a tool that stores its token. So the subscription must never be put behind OmniRoute's `cc/` provider.
- **Allowed:** the unmodified official `claude` CLI on Danny's own machine, headless (`claude -p`), signed in with his plan or with a one-year token from `claude setup-token` held in `CLAUDE_CODE_OAUTH_TOKEN`. Anthropic documents this for scripts.
- **Danny's only:** the subscription is Danny's. Friends' profiles on this install must never use it.

## What to build

1. **The CLI in both images.**
   - Install `@anthropic-ai/claude-code` at a pinned version in `Dockerfile.pipeline` and `Dockerfile`. The app container spawns `make-application`, so the button needs it too.
   - Compose passes `CLAUDE_CODE_OAUTH_TOKEN` from `.env` to both services, the same way it passes other environment.
   - Nothing in Seeker writes, prints, logs or stores the token. Danny generates it and puts it in `.env` himself.
2. **A route kind `claude-cli`.**
   - It sits beside `api-key` and `local-router` (`model-route.ts`, `ai/client.ts`).
   - A call spawns `claude -p` with no shell: the prompt goes in on stdin, with `--output-format json`, `--model <alias>`, a bounded `--max-turns`, and no tools unless the step needs them.
   - It reads `result` from the CLI's JSON and returns the same shape the existing ask functions return. Each step's JSON is parsed and checked exactly as now.
   - Timeouts and child cleanup work as `run()` already does.
3. **Which profiles may use it.** `config/seeker.json` gains `claudeCliProfiles: string[]`. The Pi sets `["danny"]`.
   - A profile not listed never uses the route.
   - The check sits where the route is resolved, with a test that profile `friend` cannot reach it.
   - Absent or empty means no profile may use it.
4. **Which steps use it, per step, by config.** `config/seeker.json` gains `claudeCli: { score?, research?, write?, review? }`, each a model alias (`sonnet`, `opus` or `haiku`) or absent.
   - The Pi sets score `sonnet`, research `sonnet`, write `opus`, review `opus`. Danny leans to quality.
   - A listed step uses the CLI before any key or router, for a listed profile.
   - The judgement rules hold:
     - with `judgementBy: claude-code`, the session still sits and lands through the doors;
     - the CLI is how ai-score answers when it would otherwise skip or fall back;
     - order: session on duty → skip; else CLI if configured → else the existing fallback (`judgementFallbackTo` / `judgementFallbackMinutes`).
   - `--prepare` uses the CLI for research, writing and its own review whenever configured. It is never stopped by judgementBy, as now.
5. **Research through the CLI.**
   - `claude -p` with only `WebSearch` allowed is asked for the same fact list the web-search step asks for now: a claim, a verbatim quote and the source URL.
   - `WebFetch` is never allowed, and every call denies it by name. It would fetch from inside this host's network, where a prompt in a page could aim it at the router, the dashboard, the LAN or a metadata address. Seeker's own guarded fetcher reads every page the research names. (Corrected 23 October 2026: this item first allowed `WebFetch`, and an automated security review removed it before anything shipped.)
   - Every fact still goes through Seeker's own verification: the guarded fetch, the quote on the page, and the employer-host rule (`research-company.ts`). An unverified fact is dropped by name, as now.
   - Nothing about the person is ever researched.
6. **Instruments are recorded.**
   - `scored_by`, `written_by`, `resume_written_by` and the reviewer read `claude-cli:<model>`.
   - The autopilot's `requireScoredBy` family matching accepts `claude-cli`, because it is a model judgement, like the skill. Update the default and the policy coercion, and drift-test the server mirror.
   - The review counts a `claude-cli` reviewer's approval as a model approval. It is never refused the way the router is.
7. **Limits.**
   - Subscription calls cost no dollars. Each call is still recorded in `ai-usage.jsonl` with its step, as `claude-cli` with `cost_usd: 0`, plus the CLI's own token counts, so the host's $10 ceiling never counts them as paid.
   - A Claude usage-limit answer (the CLI's limit message or non-zero exit) stops that run cleanly, as the ceiling does. The roles wait for the next run, and the run says so in one line.
   - prepare's existing per-day and per-role bounds stay.
8. **Router models by purpose.**
   - `SEEKER_FALLBACK_AI_MODEL` stays the default router model, used by labelling and reply-reading.
   - A new `SEEKER_ROUTER_JUDGE_MODEL` (empty means the default) is used for router scoring, letters and anything the judgement fallback hands the router.
   - The Pi will set it to an OmniRoute combo `seeker-judge`, which the controller creates.
9. **Docs.** CLAUDE.md gets a short section stating:
   - the route;
   - why the subscription never goes behind OmniRoute;
   - the profile allowlist;
   - that labelling runs on free providers by Danny's choice.

   docs/ gets the long form.

## Not in scope

- Any change to the doors, the guardrails or the autopilot's gates.
- Any change to how sittings land.
- No `cc/` provider in OmniRoute.
- No storing of the token anywhere Seeker writes.
