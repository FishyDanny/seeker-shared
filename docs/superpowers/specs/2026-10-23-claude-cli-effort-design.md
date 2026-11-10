# The Claude CLI route: a model and an effort for each step, and a measurement before Haiku scores

23 October 2026. Branch `claude-cli-effort`, from main 86c512a, which holds the route
(`docs/superpowers/specs/2026-10-23-claude-cli-route-design.md`).

## Why

Danny asked for the Pi's daily runs to use his Claude subscription (Max 5x) with Haiku
and Sonnet, with reasoning effort set per step, balancing the usage limit against
quality. The research of 23 October (Claude Code docs: model-config, CLI reference,
errors, legal) found:

- Effort is `--effort low|medium|high|xhigh|max`; Haiku 5.5, Sonnet 5.5 and Opus 5.5
  take all five. Thinking cannot be switched off on Haiku 5.5.
- `haiku` resolves to Haiku 5.5 only from CLI 2.1.293. The images pin 2.1.289.
- The session and weekly limits are shared by every model and by Danny's own
  interactive use. Opus and Sonnet also each have a family limit. Keeping the Pi off
  Opus leaves Opus for his own sessions.
- The terms forbid routing a Max plan's requests on behalf of other users.
  `pi-skill-apply.sh` runs `claude -p` on his subscription for every owned profile.

Measured volume on the Pi, 14 to 23 October: about 40 to 80 scoring calls a day on
this route (the fallback scope: chosen fields, at most 40 a run), and about 50 to 70
calls preparing at most eight roles. Scoring is the only high-volume step.

## The arrangement (to be set on the Pi after the measurement)

| Step | Model | Effort |
|---|---|---|
| score | haiku (if the measurement holds; else sonnet low) | medium |
| research | sonnet | medium |
| write (resume, letter) | sonnet | medium |
| rewrite (a revision the reviewer asked for) | haiku | medium |
| answer (the why-this-role answer) | haiku | low |
| review | sonnet | high |

## What to build

1. **The pin.** `CLAUDE_CODE_VERSION` goes to `2.1.296` in `Dockerfile` and
   `Dockerfile.pipeline`, and anywhere else that names 2.1.289 (docs, the probe notes).
2. **A model and an effort per step.**
   - `claudeCli` in `config/seeker.json` accepts, for each step, either an alias string
     as now (`"sonnet"`) or an object `{ "model": "haiku", "effort": "medium" }`.
   - The steps are `score`, `research`, `write`, `rewrite`, `answer` and `review`.
     `rewrite` and `answer` absent fall back to `write`'s setting. Any other step
     absent keeps the route it had, as now.
   - An effort outside the five levels is no effort: the step runs at the CLI's
     default, and nothing passes `--effort`. A model outside the three aliases is
     still no model, as now.
   - The call passes `--effort <level>` when one is set.
   - `server/src/config.ts` mirrors the coercion, and the existing drift test covers
     both.
3. **The instrument names the effort.** With an effort set, `scored_by`,
   `written_by`, `resume_written_by`, the reviewer and the usage record read
   `claude-cli:<resolved model>@<effort>`, for example `claude-cli:claude-haiku-5-5@medium`.
   Two efforts are two instruments: CLAUDE.md requires the producer of a score to be
   recoverable. Every reader that matches the `claude-cli` family (the autopilot's
   `requireScoredBy`, the server's mirror, the review's model-approval check, the AI
   page) must accept the suffix. A test proves each one.
4. **Which call is which step.**
   - A rewrite is the writer's call made by `rewriteFailingDocuments` and by the
     review's revision.
   - An answer is `writeAnswerStep`.
   - Every other writer call is `write`.
   - The usage record's step labels (`research`, `write`, `review`, and so on) and
     the $10 ceiling's accounting are unchanged. The new step names only choose the
     model and effort.
5. **`pi-skill-apply.sh` runs only for `claudeCliProfiles`.** It reads the list from
   `config/seeker.json`. Absent or empty means it runs for no profile and says so in
   one line, naming the reason (the subscription is Danny's alone). The owned-profiles
   check stays as well: a slug must be owned AND listed.
6. **A measurement that writes nothing.** `npm run score:ai -- --compare-score
   haiku@medium,sonnet@low --limit 30 --profile danny` (the exact flag spelling is the
   implementer's choice, documented in `docs/claude-cli-route.md`):
   - It takes the most recent roles that already carry a model score from the
     key-era (`api-key:gpt-5.5` or `skill` preferred) and are in the chosen fields,
     up to the limit.
   - It asks each named model and effort for a score through the same scoring
     request the route uses.
   - It writes no evaluation, no resume and nothing under `jobs/` or `resumes/`.
     Each call is recorded in `ai-usage.jsonl` with step `calibration`.
   - It prints a table per instrument:
     - mean absolute difference from the recorded score;
     - how many roles land on the same side of 60;
     - how many cross 60 in each direction;
     - the mean input and output tokens, and the wall time.
   - It refuses to run for a profile not in `claudeCliProfiles`, and stops cleanly
     on a usage limit, as every route call does.
7. **Docs.** `docs/claude-cli-route.md` describes the per-step shape, effort, the
   instrument suffix, the measurement and the arrangement table. The CLAUDE.md
   paragraph on the route gains one sentence on effort and one on `pi-skill-apply`.

## Not in scope

- No change to any door in `pipeline/src/land/`, any guardrail, or the autopilot's
  gates.
- No change to the $10 ceiling. CLI calls stay at cost 0.
- No Fable and no Opus in the arrangement. The config still accepts `opus`.
