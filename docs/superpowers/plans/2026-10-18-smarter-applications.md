# Smarter Applications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The autopilot sends only Danny's real candidates, each with documents researched and written just in time in the style of his 14–15 October applications and inside a $5-a-day research-and-writing ceiling; and one button on a role's page (or a pasted ad) produces the folder of files he checks and sends himself.

**Architecture:** Part A adds stop-only gates beside the existing ones in `apply/autopilot.ts` and `apply/ledger.ts`, and teaches the policy editor and MCP tool the fields they read. Part B adds a research layer (a provider web search finds sources; Seeker's own guarded fetch verifies every quoted sentence before it may be used) and a `score:ai --prepare` step that researches, writes and reviews only the roles the autopilot's own local gates choose, landing everything through the `land/` doors; the autopilot then sends only documents carrying the current research digest. Part C runs the same prepare step for one role on demand, assembles his folder's files under `sync/<slug>/applications/<id>/`, holds that role from the autopilot until "I sent it", and a workstation script copies each pack into the vault.

**Tech Stack:** TypeScript on Node 22 run with tsx; Express (`server/`); React + Vite (`dashboard/`); OpenAI Chat Completions (existing `ai/client.ts`) and the Responses API with the `web_search` tool (new); pdflatex for letter PDFs; the repo's `check()` test harness in `pipeline/test` and `server/test`, vitest in `dashboard/test`; POSIX sh for the Pi scripts.

**Spec:** docs/superpowers/specs/2026-10-18-smarter-applications-design.md

## Global Constraints

- `client` leaves Danny's `onlyFamilies` (it stays a family in `MATCHERS`, so a recruitment title keeps a family and cannot fall back to a track): target `["insurance", "finance", "data", "software"]`, keeping his existing order.
- A title in no family is admitted on its search track only when it names the work of a family in `onlyFamilies` (`namesChosenWork`); the track allowlist's generic words admit nothing.
- Accountant, accounting and insolvency titles are skipped under `skipOtherDisciplines`, whatever the ad says about technical skills.
- Early-career `minScore` 60 on the Pi; the autopilot's floor is `max(minScore, CONFIG.tailorThreshold)`.
- `tailorThreshold` 60 on the Pi (`config/seeker.json`, a per-host file deploy-pi excludes); `coverLetterThreshold` stays 60.
- One application per employer (agencies included, by `companyKey`) per 14 days: `employerCooldownDays` default 14, read from the ledger and from packs waiting for Danny; names that identify nobody ("Private Advertiser", "Confidential") are never compared.
- An ad paid by the hour or casual is skipped when the title's family is not in `onlyFamilies` (read from `salary_range`, the title and `employment_type`, never body prose).
- `dailyCap: 8` and `perBoardDailyCap.seek: 8`.
- Every new policy field can only stop an application; `enabled` and the consent record are untouched by every task.
- Research and writing spend ceiling: `dailyWritingBudgetUsd` default 5, per profile per local (Sydney) day, counting `ai-usage.jsonl` lines whose step is `research` or `write`; a stop, never a reason to write less well; scoring, mail and the reviewer are outside it; an unpriced api-key call counts as $0.50.
- Research and writing on `SEEKER_WRITER_MODEL` (gpt-5.5 on the Pi); scoring stays on `SEEKER_OPENAI_MODEL` (gpt-4.1 on the Pi). Research needs the api-key route; the local router gets letters argued from the ad alone.
- The automatic reviewer reads only just-in-time documents (those carrying the current research digest).
- Education rule unchanged: marks of 65 or more (`resumeEducationFor`), Danny 18 October.
- Old-style documents (no research digest, or a digest that no longer matches the role's notes) are never sent by the autopilot; a chosen role gets fresh documents first.
- "Why do you want this role" answers: only by the autopilot, only on SEEK Quick Apply plans (`source === "seek-dom"`), only from his recorded `Motivation, for <family> roles:` line through `land/form-answers.ts`, only under consent version `"2026-10-18.1"` or later; the button never drafts them. Every other held-back category stays held back.
- Every document lands through a `land/` door; nothing repairs a refused document (a refusal is asked for again whole, or the role waits); `written_by`, `resume_written_by` and `researched_by` name the instrument.
- An employer figure may appear in a letter only when a verified research fact quotes it and the sentence carrying it names the employer and has no first person; every other number is still checked against USER.md (and the ad's title) exactly as now.
- Research fetches go through one guarded fetch: robots.txt for the path, every redirect hop resolved and checked, private addresses refused.
- `profiles/` is Danny's: exemplars and motivation lines are staged for him and installed on the Pi by him, with a backup.
- No explicit `any`; Australian spelling for every name coined here (`sanitise`, `normalise`, `organisation`); no emojis in comments; comments say why.
- Tests: `npx tsx test/<file>.test.ts` from `pipeline/` or `server/`; `npx vitest run test/<file>` from `dashboard/`; full suites `node test/run-unit.mjs` in `pipeline/` and `server/`; `npm run typecheck` in `pipeline/` and `dashboard/`, `npx tsc --noEmit -p tsconfig.json` in `server/`.
- Commits list their files explicitly. Never `git add -A`: other sessions have uncommitted files here (`config/auto-apply-policy.json`, `config/seeker.json`, `pipeline/package.json`, `docs/external-jd-workflow.md`, `pipeline/src/render-external.ts`, `.claude/launch.json`). Nothing in this plan depends on `render-external.ts` being committed: packs are rendered through the committed `render-resume.ts` and `render-cover-letter.ts`.

## Review Focus

1. **A prepared role is still refused at send, so a night sends nothing and reads as quiet.** The fresh gate, `documentFaults` (a stale PDF, a door rule), `requireReview`'s digest and the ceiling are four separate checks; if prepare satisfies three, the loop never converges. Test `prepare-to-send.test.ts` in **Task 16**: a role prepared end to end in a scratch profile (stubbed model) passes `freshDocuments`, `localSkip`, every `documentFaults` rule and `reviewMatches`, and `chooseForDocuments` no longer returns it.
2. **The ceiling counts the wrong day or the wrong steps.** `ai-usage.jsonl` was dated in UTC (09:00 Sydney is the previous UTC day, the bug `ledger.ts` 356-372 records for the cap), one global step label covered a whole run, and scoring alone costs $9–30 a day. Test `writing-budget.test.ts` in **Task 6**: score, letters, review and email-scan lines are excluded; a 22:30Z line is the next Sydney day; an api-key line with null tokens costs $0.50, a local-router line $0; yesterday's lines are excluded.
3. **A research figure is laundered into a claim about Danny, or a properly cited one stops the night.** Test `letter-numbers.test.ts` in **Task 9**: "Our platform processes 15 million transactions" (first person) and "The platform processes 15 million transactions" (names no employer) are refused even though a fact quotes the figure; "Acme Data processes 15 million data transactions a day" passes; and `validate` over a landed letter carrying that cited figure exits 0.
4. **A motivation answer reaches the wrong question, form or consent.** Test `motivation-answers.test.ts` in **Task 17**: "Tell us about a time you resolved a conflict" stays `operator_only`; a Greenhouse (`ats-api`) plan's "Why do you want to join us?" stays `operator_only`; a select field stays unanswered; a consent of version `2026-08-26.1` leaves it `operator_only`; only a SEEK `seek-dom` free-text "Why do you want to work for Xero?" with a landed answer gets a value and `written_by`.
5. **The button and the autopilot both send the same role.** A pack written after the autopilot gathered its candidates, or "I sent it" refused for a Quick Apply role with a pack. Test `held.test.ts` in **Task 20**: a pack written between `gatherCandidates` and the role's turn in the loop yields `skipped_held_for_person`; the employer rule counts the pack for 14 days; and `server/test/handover-pack.test.ts` shows a SEEK Quick Apply role with a pack on the hand-over list and accepted by `markSentByHand`.

---

## Part A — selection gates

Each gate only removes candidates. Part A deploys on its own: the autopilot keeps sending old-style documents until Part B lands, but to fewer, better roles.

### Task 1: What `readCandidates` admits: chosen work, no accountants, the tailoring floor

**Files:**
- Modify: `pipeline/src/apply/autopilot.ts` (`FLOOR_WORK` and `inChosenFields` 357-372, `OTHER_DISCIPLINE`/`otherDiscipline` 385-395, `readCandidates` 1903-1996)
- Test: `pipeline/test/only-families.test.ts`, `pipeline/test/other-discipline.test.ts`, `pipeline/test/score-floor.test.ts` (create)

**Interfaces:**
- Consumes: `classifyRole` (`role-families.ts` 415), `RoleFamilyId` (`role-families.ts` 40), `CONFIG.tailorThreshold` (`config.ts` 105).
- Produces:
  - `export const FAMILY_WORK: Readonly<Partial<Record<RoleFamilyId, RegExp>>>`
  - `export function namesChosenWork(title: string, onlyFamilies: readonly string[]): boolean`
  - `inChosenFields(family, track, levels, title)` unchanged in signature; a family-less title now also needs `namesChosenWork(title, levels.onlyFamilies)`.
  - `const ACCOUNTING_TITLE = /\b(accountants?|accounting|insolvenc\w*)\b/i`; `otherDiscipline(title, body)` returns true for it before the `TECHNICAL_TITLE` and `ASKS_TECHNICAL` exceptions (`NEEDS_THEIR_DEGREE` has no accounting term, so the exception is what let the two accountant roles through).
  - `export function scoreDecision(score: number, earlyCareer: boolean, minScore: number, minScoreOtherLevels: number | null, tailorThreshold: number): "ok" | "below_score" | "other_level"`, used by `readCandidates` in place of the checks at 1932-1935 and 1985-1988. The floor is `max(minScore, tailorThreshold)`: a role the writer may not tailor for can never get fresh documents (Part B), so it is not a candidate.

`FAMILY_WORK` (title only, never the body):

```ts
software: /\b(software|technolog(?:y|ies|ical)|tech|digital\s+(?:technology|transformation|product|engineer\w*|developer|analyst)|cyber|cloud|computer|computing|coding|programming|developer|devops|automation|platform\s+(?:owner|engineer\w*|analyst|specialist|manager)|infrastructure\s+(?:engineer\w*|analyst|specialist|platform|owner|manager)|engineering\s+(?:graduate|intern|trainee|cadet))\b/i,
data: /\b(data|analytics|analysts?|insights?|statistic\w*|quantitative|machine\s+learning|ai|artificial\s+intelligence)\b/i,
finance: /\b(financ\w*|banking|invest\w*|wealth|markets?|trading|treasury|credit|lending|loans?|deposits?|mortgages?|funds?|economic\w*|commerce|payments?)\b/i,
insurance: /\b(insur\w*|actuar\w*|underwrit\w*|claims|risk|pricing|reserving|superannuation|pension\w*)\b/i,
```

Software is also matched by the case-sensitive `/\b(?:IT|ICT)\b/`: titles write the acronym in capitals, and a case-insensitive `it` would match ordinary English. The four existing "still sent on its track" checks in `only-families.test.ts` ("Product Manager Retail- Deposits", "Restaurant Infrastructure Platform Owner", "IT Business Solutions Manager Sydney | Retail Fashion", "Warehouse Systems Analyst") stay green under these lists; Step 1 adds them to the run as a guard against narrowing too far.

- [ ] **Step 1: Write the failing tests.**

```ts
// only-families.test.ts, appended. `chosen` is the existing four-family policy.
for (const title of ["Administrator", "Studio Administrator", "Shipping Administrator", "HR Administrator",
  "HR Coordinator", "Graduate Consultant", "Product Coordinator", "Office Trainee", "Graduate Program",
  "Digital Marketing Coordinator", "Food Bank Coordinator"]) {
  check(`"${title}" is not admitted on a software track`, fam(title) === null && !inChosenFields(null, "software", chosen, title), String(fam(title)));
}
for (const title of ["Technology Graduate Program", "Graduate Analyst", "AI Graduate Program",
  "Capital Markets Graduate", "Graduate Risk Program", "Performance Analyst"]) {
  check(`"${title}" names chosen work and is admitted`, fam(title) === null && inChosenFields(null, "software", chosen, title), String(fam(title)));
}
check("work of a family not chosen admits nothing", !namesChosenWork("Technology Graduate Program", ["insurance"]));
// The existing "a graduate accountant is sent" check stays true: inChosenFields still places it in
// finance; otherDiscipline (below) is what now skips it.

// other-discipline.test.ts, appended
check("a graduate accountant is another discipline", otherDiscipline("Graduate Accountant", "Strong Excel and analytical skills."));
check("a systems accountant is too", otherDiscipline("Systems Accountant", "problem-solving, Python"));
check("insolvency is", otherDiscipline("Insolvency Graduate", "analytical skills"));
check("an account manager is not", !otherDiscipline("Account Manager", ""));

// score-floor.test.ts
check("an early-career 59 is below a 60 tailoring floor", scoreDecision(59, true, 25, 65, 60) === "below_score");
check("an early-career 60 is ok", scoreDecision(60, true, 25, 65, 60) === "ok");
check("a non-early-career 64 is other_level", scoreDecision(64, false, 60, 65, 60) === "other_level");
check("minScore above the threshold still binds", scoreDecision(62, true, 70, null, 60) === "below_score");
```

- [ ] **Step 2: Run them.** `cd pipeline && npx tsx test/only-families.test.ts && npx tsx test/other-discipline.test.ts && npx tsx test/score-floor.test.ts` — expected FAIL (`namesChosenWork`, `scoreDecision` missing; accountant checks false).
- [ ] **Step 3: Implement** `FAMILY_WORK`, `namesChosenWork`, `ACCOUNTING_TITLE` and `scoreDecision` in `pipeline/src/apply/autopilot.ts`; in `inChosenFields` the family-less branch becomes `!(FLOOR_WORK...) && namesChosenWork(title, families) && track in onlyTracks`. Comments record the 18 October evidence (five family-less titles on the software track, two accountant roles).
- [ ] **Step 4: Run.** The three tests above, then `npx tsx test/early-career-policy.test.ts && npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/apply/autopilot.ts pipeline/test/only-families.test.ts pipeline/test/other-discipline.test.ts pipeline/test/score-floor.test.ts` — "A family-less title must name chosen work, accountants are another discipline, and the floor is never under the tailoring threshold".

### Task 2: Hourly or casual pay outside the chosen families

**Files:**
- Modify: `pipeline/src/pay.ts` (export the period test beside `HOURLY` at 13), `pipeline/src/apply/autopilot.ts` (`readCandidates`, `AutopilotReport.dropped_before_considering` 272-286, the console line block 2148-2185)
- Test: `pipeline/test/pay.test.ts`, `pipeline/test/hourly-gate.test.ts` (create)

**Interfaces:**
- Produces:
  - `export function paidByTheHour(salary: string | undefined): boolean` (the existing `HOURLY` and `DAILY` tests, `FOREIGN` excluded)
  - `export function hourlyOrCasual(ad: Pick<RawAd, "job_title" | "salary_range" | "employment_type">): string | null` — a reason ("pays by the hour: $27 – $32 per hour", "casual: the title says so", "casual: employment type") or null. Casual is read from the title (`/\bcasual\b/i`) and `employment_type` only: SEEK raw ads carry no `employment_type`, and reading prose would be a guess.
  - `export function payBasisAllowed(family: string | null, onlyFamilies: readonly string[], ad: Pick<RawAd, "job_title" | "salary_range" | "employment_type">): boolean` — true when `onlyFamilies` is empty, the family is in it, or `hourlyOrCasual` is null.
  - `dropped_before_considering.pay_basis?: number` ("Absent on older reports"), counted and printed like `other_field`.

- [ ] **Step 1: Write the failing tests.**

```ts
check("an hourly range is hourly", paidByTheHour("$27 – $32 per hour"));
check("AUD 42 per hour is hourly", paidByTheHour("AUD 42 per hour"));
check("an annual salary is not", !paidByTheHour("$75,000 – $85,000 + super"));
check("a casual title is casual", hourlyOrCasual({ job_title: "Christmas Casual - Campbelltown", salary_range: undefined }) !== null);
check("a permanent annual role is neither", hourlyOrCasual({ job_title: "Graduate Analyst", salary_range: "$80k" }) === null);
const four = ["insurance", "finance", "data", "software"];
check("hourly outside the families is held", !payBasisAllowed(null, four, { job_title: "Graduate Analyst", salary_range: "$35 per hour" }));
check("hourly inside a chosen family is sent", payBasisAllowed("software", four, { job_title: "Junior Developer", salary_range: "$40 per hour" }));
check("no family list means no hold", payBasisAllowed(null, [], { job_title: "Casual Assistant", salary_range: "$30 per hour" }));
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/pay.test.ts && npx tsx test/hourly-gate.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** in `pay.ts`; in `readCandidates` after the `inChosenFields` check, `if (!payBasisAllowed(role.family?.id ?? null, levels.onlyFamilies ?? [], ad)) { dropped.pay_basis += 1; continue; }`.
- [ ] **Step 4: Run** both tests plus `npx tsx test/only-families.test.ts && npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/pay.ts pipeline/src/apply/autopilot.ts pipeline/test/pay.test.ts pipeline/test/hourly-gate.test.ts` — "Hourly and casual ads are held outside the chosen families".

### Task 3: One application per employer per 14 days

**Files:**
- Modify: `pipeline/src/apply/ledger.ts` (beside `checkDuplicate` 310-354), `pipeline/src/apply/policy.ts` (`ProfilePolicy` after `duplicateCooldownDays` 286, `DEFAULT_PROFILE` 353-377, `coerceProfile` 479-485), `pipeline/src/apply/autopilot.ts` (`loopWillSkip` 837-846, the loop after the mailbox duplicate check 1016-1025, `CandidateOutcome` union 137-237)
- Test: `pipeline/test/employer-cooldown.test.ts` (create)

**Interfaces:**
- Produces:
  - `ProfilePolicy.employerCooldownDays: number` — default 14, bounds 0–3650, 0 turns it off.
  - `export interface HeldApplication { id: string; company: string; made_at: string }` (filled from packs in Task 20; `[]` until then)
  - `export const NAMELESS_EMPLOYER = /^(private advertiser|confidential|anonymous|private employer|undisclosed)$/i`
  - `export function checkEmployerCooldown(ledger: Ledger, company: string, days: number, now: Date, held?: readonly HeldApplication[]): DuplicateVerdict`
  - outcome `"skipped_same_employer"` with a reason naming the earlier application and its date.
- The loop checks `workingLedger`, so a send earlier in the same run stops a second role at that employer.

- [ ] **Step 1: Write the failing test.**

```ts
const now = new Date("2026-10-18T03:00:00Z");
const ledger = { version: 1 as const, entries: [makeEntry({ company: "Acme Recruitment", title: "HR Coordinator", board: "seek", job_id: "a", authorised_by: "policy", submitted_at: "2026-10-17T00:00:00Z" })] };
check("the same agency within 14 days is held", checkEmployerCooldown(ledger, "Acme Recruitment Pty Ltd", 14, now).duplicate);
check("another employer is not", !checkEmployerCooldown(ledger, "Xero", 14, now).duplicate);
check("15 days later it is allowed", !checkEmployerCooldown(ledger, "Acme Recruitment", 14, new Date("2026-11-02T03:00:00Z")).duplicate);
check("0 days turns it off", !checkEmployerCooldown(ledger, "Acme Recruitment", 0, now).duplicate);
check("Private Advertiser identifies nobody", !checkEmployerCooldown({ version: 1, entries: [makeEntry({ company: "Private Advertiser", title: "x", board: "seek", job_id: "p", authorised_by: "policy", submitted_at: "2026-10-17T00:00:00Z" })] }, "Private Advertiser", 14, now).duplicate);
const held = [{ id: "rp", company: "Acme Data", made_at: "2026-10-16T00:00:00Z" }];
const v = checkEmployerCooldown({ version: 1, entries: [] }, "Acme Data", 14, now, held);
check("a pack waiting for Danny counts", v.duplicate && /made for you/.test(v.reason ?? ""), v.reason);
check("the policy default is 14", coerceProfile({}).employerCooldownDays === 14);
check("an out-of-range value falls back", coerceProfile({ employerCooldownDays: -1 }).employerCooldownDays === 14);
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/employer-cooldown.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** `checkEmployerCooldown` (companyKey compare; empty or nameless key never compared; newest match within `days` wins; held entries reported as "an application made for you to send on <date>"); the policy field; the loop check and the same check in `loopWillSkip`.
- [ ] **Step 4: Run** the new test and `npx tsx test/drive-duplicate-gate.test.ts && npx tsx test/early-career-policy.test.ts && npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/apply/ledger.ts pipeline/src/apply/policy.ts pipeline/src/apply/autopilot.ts pipeline/test/employer-cooldown.test.ts` — "One application per employer per fortnight, agencies included".

### Task 4: The policy editor and MCP tool learn the fields these gates read

**Files:**
- Modify: `server/src/settings.ts` (`PolicySettings` 76-136, `DEFAULTS` 139-162, `BOUNDS` 173-179, `toSettings` 224-283, `PolicyPatch` 314-349, `writePolicySettings` 362+), `server/src/role-family.ts` (export the ids), `mcp/seeker-mcp.mjs` (`seeker_set_apply_limits` schema 378+ and `seeker_apply_limits` text), `dashboard/src/types.ts`, `dashboard/src/policyDraft.ts`, `dashboard/src/components/SettingsView.tsx` (the early-career block near 1655)
- Test: `server/test/policy-fields-settings.test.ts` (create), `server/test/role-family-drift.test.ts`, `server/test/mcp-drift.test.ts`, `dashboard/test/policy-draft.test.ts`

**Interfaces:**
- Produces:
  - `export const FAMILY_IDS = ["software", "data", "finance", "insurance", "client", "operations"] as const` in `server/src/role-family.ts`, drift-tested against `FAMILIES.map((f) => f.id)` in the pipeline.
  - `PolicySettings` gains `onlyFamilies: string[]`, `skipOtherDisciplines: boolean`, `employerCooldownDays: number` (default 14).
  - `PolicyPatch` gains the same three. `onlyFamilies`: every id must be in `FAMILY_IDS` (else `SettingsRefused` naming the unknown id), duplicates dropped, order kept ("the order is the reading order"). `skipOtherDisciplines`: boolean or refused, as `holdAdsWithInstructions` is. `employerCooldownDays`: `BOUNDS` 0–3650.
  - MCP: the three properties with descriptions saying each can only stop applications; `enabled` and consent still absent.
  - Dashboard: the three shown and editable (ordered checkboxes for families, a checkbox, a number), `policyDraft` emits only changed fields.

- [ ] **Step 1: Write the failing tests.**

```ts
// server/test/policy-fields-settings.test.ts, against a scratch config/ under SEEKER_ROOT
const after = await writePolicySettings("t", { onlyFamilies: ["insurance", "finance", "data", "software"] });
check("families are written in order", after.onlyFamilies.join() === "insurance,finance,data,software");
await refuses(() => writePolicySettings("t", { onlyFamilies: ["software", "sales"] }), /sales/);
check("employer cooldown defaults to 14", (await readPolicySettings("t")).employerCooldownDays === 14);
await refuses(() => writePolicySettings("t", { employerCooldownDays: 5000 }), /between 0 and 3650/);
await refuses(() => writePolicySettings("t", { skipOtherDisciplines: "yes" as unknown as boolean }), /true or false/);
check("enabled is untouched by these", (await readPolicySettings("t")).enabled === false);
// role-family-drift.test.ts: FAMILY_IDS equals the pipeline's FAMILIES ids, in any order
// policy-draft.test.ts: a draft changing only employerCooldownDays yields { employerCooldownDays: 21 }
```

- [ ] **Step 2: Run.** `cd server && npx tsx test/policy-fields-settings.test.ts && npx tsx test/role-family-drift.test.ts && npx tsx test/mcp-drift.test.ts`; `cd dashboard && npx vitest run test/policy-draft.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** in the files above; the server's `DEFAULTS` mirror `DEFAULT_PROFILE` (`employerCooldownDays: 14`, `onlyFamilies: []`, `skipOtherDisciplines: false`).
- [ ] **Step 4: Run** the same commands, then `cd server && node test/run-unit.mjs` and `cd dashboard && npm run typecheck && npx vitest run test/design-lint.test.ts` — expected PASS.
- [ ] **Step 5: Commit** `server/src/settings.ts server/src/role-family.ts mcp/seeker-mcp.mjs dashboard/src/types.ts dashboard/src/policyDraft.ts dashboard/src/components/SettingsView.tsx server/test/policy-fields-settings.test.ts server/test/role-family-drift.test.ts server/test/mcp-drift.test.ts dashboard/test/policy-draft.test.ts` — "The settings page and the MCP tool can read and set the families, the other-discipline skip and the employer cooldown".

**Part A deploy checkpoint:** the Part A block of Task 25's deploy steps.

---

## Part B — research and writing

Order matters for staying deployable: Tasks 5-15 add research, the new letter and resume standards, the shared gate list and the prepare step without changing what the autopilot sends; Task 16 switches the autopilot to fresh documents and the cycle scripts to `--prepare` in one commit.

### Task 5: Probe the web search the research step will use, and keep the answer as a fixture

**Needs Danny's go-ahead:** one paid call on the workstation's key, under $0.10.

**Files:**
- Create: `pipeline/src/probe-web-search.ts`, `pipeline/test/fixtures/web-search-response.json`
- Test: `pipeline/test/web-search-fixture.test.ts` (create)

**Interfaces:**
- Produces: a saved Responses API payload for `model: SEEKER_WRITER_MODEL` with `tools: [{ type: "web_search" }]`, recording whether `text.format: { type: "json_object" }` was accepted alongside the tool (CLAUDE.md: probe a source first and write against the payload that came back).

- [ ] **Step 1: Write the test** against the fixture's shape:

```ts
const payload = JSON.parse(await readFile("test/fixtures/web-search-response.json", "utf8")) as { output: Array<{ type: string; content?: Array<{ type: string; annotations?: Array<{ type: string; url?: string }> }> }>; usage: { input_tokens: number; output_tokens: number } };
check("at least one search was made", payload.output.some((o) => o.type === "web_search_call"));
check("the message carries url citations", payload.output.some((o) => o.type === "message" && (o.content ?? []).some((c) => (c.annotations ?? []).some((a) => a.type === "url_citation" && typeof a.url === "string"))));
check("usage reports input and output tokens", typeof payload.usage.input_tokens === "number" && typeof payload.usage.output_tokens === "number");
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/web-search-fixture.test.ts` — expected FAIL (no fixture).
- [ ] **Step 3: Implement** the probe: `npx tsx src/probe-web-search.ts --company "Acme Data" --out test/fixtures/web-search-response.json` posts once to `responsesUrl(route.url)` (chat URL with `/chat/completions` replaced by `/responses`), first with `text.format` json_object; on a 400 naming the format, once more without it, and prints which was accepted. Write the payload with nothing added. Run it once, with Danny's OK.
- [ ] **Step 4: Run** the test — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/probe-web-search.ts pipeline/test/fixtures/web-search-response.json pipeline/test/web-search-fixture.test.ts` — "Probe: the Responses API web search, its citations and its usage, kept as a fixture" (the message says whether JSON mode was accepted with the tool).

### Task 6: Spend: local-day usage lines, a label per call, mirrored prices, the $5 ceiling

**Files:**
- Create: `pipeline/src/ai/prices.ts`, `pipeline/src/spend.ts`, `server/test/prices-drift.test.ts`
- Modify: `pipeline/src/ai/usage.ts` (`UsageLine` 39-56, `usageLine` 90-106, `recordUsage` 115), `pipeline/src/ai/client.ts` (the `recordUsage` call at 206), `pipeline/src/config.ts` (96-105, 165), `server/src/config.ts` (29-36, 81), `server/src/usage.ts` (`BUILT_IN_PRICES` 75-87, totals), `pipeline/src/ai-score.ts` (`setUsageContext` at 752)
- Test: `pipeline/test/writing-budget.test.ts` (create), `pipeline/test/ai-usage.test.ts`, `server/test/config-drift.test.ts`

**Interfaces:**
- Produces:
  - `UsageLine.at` is the local day (the offset arithmetic of `localDayOf`, `ledger.ts` 373; the containers run `TZ=Australia/Sydney`). Lines already written keep their UTC day; the ceiling reads only today's lines, so the change touches at most the deploy day.
  - `UsageLine.web_search_calls: number | null` (absent on older lines, read as null).
  - `export function withUsageStep<T>(step: string, work: () => Promise<T>): Promise<T>` — sets `context.step` for the work and restores it, so one process can score, research and write under the right labels.
  - `recordUsage(route, usage, ok, extra?: { webSearchCalls?: number })`.
  - `pipeline/src/ai/prices.ts`: `export const BUILT_IN_PRICES: Record<string, Price>` (a copy of the server's), `export const WEB_SEARCH_CALL_USD = 0.01`, `export const UNPRICED_CALL_USD = 0.5`, `export function priceFor(model: string, table: Record<string, Price>): Price | null`.
  - `pipeline/src/spend.ts`: `export const CEILING_STEPS: readonly string[] = ["research", "write"]`, `export function lineCostUsd(line: UsageLine, table: Record<string, Price>): number` (local-router 0; api-key with null tokens or no price `UNPRICED_CALL_USD`), `export interface WritingBudget { day: string; ceilingUsd: number; spentUsd: number; remainingUsd: number }`, `export async function writingBudget(syncRoot: string, now?: Date): Promise<WritingBudget>` (absent file is zero spent; an unreadable file throws and the caller does no model work), `export const CALL_ESTIMATE_USD: Readonly<Record<"facts" | "notes" | "resume" | "letter" | "answer", number>> = { facts: 0.6, notes: 0.3, resume: 0.5, letter: 0.4, answer: 0.15 }`, `export function allows(budget: WritingBudget, estimateUsd: number): boolean` (`spent + estimate <= ceiling`).
  - `CONFIG.dailyWritingBudgetUsd: number` in both config modules (default 5, bounds 0–100).
  - Server `usage.ts` prices `web_search_calls` at `WEB_SEARCH_CALL_USD`; `server/test/prices-drift.test.ts` holds the two tables and both constants equal.
  - ai-score's single `step: "score"` becomes per call: scoring `score`, letters-only `letters`, research `research`, resume/letter/answer writes `write`, the reviewer `review`.

- [ ] **Step 1: Write the failing tests.**

```ts
process.env.TZ = "Australia/Sydney";
check("22:30 UTC on the 18th is the 19th in Sydney", usageLine({ kind: "api-key", model: "gpt-5.5" }, undefined, true, new Date("2026-10-18T22:30:00Z")).at === "2026-10-19");
const lines = [
  { at: "2026-10-19", step: "score", route: "api-key", model: "gpt-4.1", prompt_tokens: 1_000_000, completion_tokens: 100_000, ok: true },
  { at: "2026-10-19", step: "research", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true, web_search_calls: 4 },
  { at: "2026-10-19", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: null, completion_tokens: null, ok: true },
  { at: "2026-10-19", step: "write", route: "local-router", model: "auto/best-fast", prompt_tokens: null, completion_tokens: null, ok: true },
  { at: "2026-10-19", step: "review", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true },
  { at: "2026-10-19", step: "letters", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true },
  { at: "2026-10-19", step: "email-scan", route: "api-key", model: "gpt-4.1-mini", prompt_tokens: 500_000, completion_tokens: 5_000, ok: true },
  { at: "2026-10-18", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true },
];
// written to a scratch sync/t/ai-usage.jsonl
const b = await writingBudget(syncRoot, new Date("2026-10-19T02:00:00Z"));
check("only research and write, today", Math.abs(b.spentUsd - (0.5 + 0.3 + 0.04 + 0.5)) < 1e-9, String(b.spentUsd));
check("the ceiling is $5 by default", b.ceilingUsd === 5);
check("a $0.60 call is allowed at $1.34", allows(b, 0.6));
check("a $4 call is not", !allows(b, 4));
// absent file: spentUsd 0; a directory where the file should be: throws
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/writing-budget.test.ts && npx tsx test/ai-usage.test.ts`; `cd server && npx tsx test/prices-drift.test.ts && npx tsx test/config-drift.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** as listed. In `client.ts`, `askJson` passes no `extra`; the web search client (Task 7) passes `webSearchCalls`.
- [ ] **Step 4: Run** the four tests, then `npm run typecheck` in `pipeline/` and `node test/run-unit.mjs` in `server/` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/ai/prices.ts pipeline/src/spend.ts pipeline/src/ai/usage.ts pipeline/src/ai/client.ts pipeline/src/config.ts server/src/config.ts server/src/usage.ts pipeline/src/ai-score.ts pipeline/test/writing-budget.test.ts pipeline/test/ai-usage.test.ts server/test/prices-drift.test.ts server/test/config-drift.test.ts` — "Usage is dated by the local day and labelled per call, and research and writing have a daily ceiling".

### Task 7: Research transport: one guarded fetch, verbatim verification, the web search client

**Files:**
- Create: `pipeline/src/extract/guarded-fetch.ts`, `pipeline/src/research/verify.ts`, `pipeline/src/ai/web-search.ts`
- Modify: `pipeline/src/research-company.ts` (move `guardedFetch` 251-290 and `isPrivateAddress` 203-213 out, re-export `isPrivateAddress`; `readSite` 293 uses `robotsAllow`)
- Test: `pipeline/test/guarded-fetch.test.ts`, `pipeline/test/verify-quote.test.ts`, `pipeline/test/web-search.test.ts` (create); `pipeline/test/research-company.test.ts` unchanged and passing

**Interfaces:**
- Produces:
  - `export interface FetchDeps { lookup: (host: string) => Promise<Array<{ address: string }>>; fetch: typeof fetch }` (defaults are the real ones)
  - `export type GuardedResult = { ok: true; text: string; finalUrl: string } | { ok: false; why: string }`
  - `export async function guardedFetch(url: string, deps?: FetchDeps): Promise<GuardedResult>` (moved unchanged: every hop resolved, private address refused, four hops)
  - `export async function robotsAllow(url: string, deps?: FetchDeps): Promise<{ ok: boolean; why: string }>` (robots.txt for that path, `parseRobots`/`isDisallowed` from `extract/getro.ts`; a 404/410 robots permits; any other failure refuses)
  - `export function normaliseForMatch(text: string): string` (entities decoded, whitespace collapsed, curly quotes and dashes unified, lower-cased)
  - `export type QuoteCheck = { verified: true; finalUrl: string } | { verified: false; why: string }`
  - `export async function verifyQuote(url: string, quote: string, deps?: FetchDeps): Promise<QuoteCheck>` (robots, guarded fetch, `htmlToText`, normalised substring; a quote under 40 characters is refused as too short to prove anything)
  - `export function responsesUrl(chatUrl: string): string`
  - `export interface WebCitation { url: string; title: string; text: string }`
  - `export interface WebSearchAnswer<T> { value: T; citations: WebCitation[]; searches: number; instrument: string }`
  - `export interface WebSearchOptions { system: string; user: string; maxOutputTokens?: number; reasoningEffort?: "low" | "medium" | "high"; jsonMode: boolean }`
  - `export function parseWebSearchResponse(payload: unknown): { text: string; citations: WebCitation[]; searches: number; usage: ReportedUsage } | null`
  - `export async function askWithWebSearch<T>(route: ModelRoute, options: WebSearchOptions): Promise<AskResult<WebSearchAnswer<T>>>` — api-key only (`{ ok: false, problem: "no_route", detail: "web research needs a provider key" }` otherwise); records usage once per response with `webSearchCalls`; the same failure discrimination as `askJson`; `jsonMode` follows what Task 5 found.

The model finds sources and proposes sentences; the provider's own fetch cannot honour this install's robots or private-address rules, so nothing it proposes is used until `verifyQuote` has read the page itself.

- [ ] **Step 1: Write the failing tests** with stubbed `FetchDeps` and a stubbed `globalThis.fetch`:

```ts
check("a public name resolving privately is refused", !(await guardedFetch("https://evil.example/", deps({ "evil.example": "10.0.0.5" }))).ok);
check("a redirect into the LAN is refused", !(await guardedFetch("https://ok.example/a", deps({ "ok.example": "93.184.216.34", "lan.example": "192.168.1.2" }, { "https://ok.example/a": [302, "https://lan.example/"] }))).ok);
check("a disallowed path is not read", !(await robotsAllow("https://ok.example/news/x", deps(publicHosts, { "https://ok.example/robots.txt": [200, "User-agent: *\nDisallow: /news/"] }))).ok);
check("an entity-encoded page matches its quote", (await verifyQuote("https://ok.example/p", "you cannot govern AI without first governing your data", page("<p>You cannot govern AI without first governing your data&#8217;s</p>"))).verified);
check("a paraphrase does not", !(await verifyQuote("https://ok.example/p", "governing data comes before governing AI, the CEO said", page("<p>You cannot govern AI without first governing your data</p>"))).verified);
check("a page with only script content does not", !(await verifyQuote("https://ok.example/p", "you cannot govern AI without first governing your data", page("<script>render()</script>"))).verified);
const parsed = parseWebSearchResponse(JSON.parse(await readFile("test/fixtures/web-search-response.json", "utf8")));
check("the fixture parses with citations and searches", parsed !== null && parsed.citations.length > 0 && parsed.searches > 0);
check("the router route has no web research", !(await askWithWebSearch({ kind: "local-router", model: "auto", url: "http://r/v1/chat/completions", apiKey: "" }, opts)).ok);
// with globalThis.fetch returning the fixture: one ai-usage line, step "research", web_search_calls === parsed.searches
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/guarded-fetch.test.ts && npx tsx test/verify-quote.test.ts && npx tsx test/web-search.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** the three modules; `research-company.ts` imports from `extract/guarded-fetch.ts` and re-exports `isPrivateAddress` so its test still finds it.
- [ ] **Step 4: Run** the three tests plus `npx tsx test/research-company.test.ts && npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/extract/guarded-fetch.ts pipeline/src/research/verify.ts pipeline/src/ai/web-search.ts pipeline/src/research-company.ts pipeline/test/guarded-fetch.test.ts pipeline/test/verify-quote.test.ts pipeline/test/web-search.test.ts` — "Research transport: one guarded fetch, quotes verified on the page, and a web search client that meters its searches".

### Task 8: Employer facts and per-role research notes, with their door and his Markdown shape

**Files:**
- Create: `pipeline/src/research/types.ts`, `pipeline/src/research/employer-facts.ts`, `pipeline/src/research/role-notes.ts`, `pipeline/src/research/notes-markdown.ts`, `pipeline/src/land/research-notes.ts`
- Test: `pipeline/test/research-notes.test.ts` (create)

**Interfaces:**
- Produces (`research/types.ts`):

```ts
export const DOCUMENT_STANDARD = "2026-10-18";
export interface EmployerFact { id: string; claim: string; quote: string; url: string; title: string; published: string | null; source: "web" | "ad" }
export interface EmployerFacts { company: string; key: string; researched_at: string; researched_by: string; researchable: boolean; why_not?: string; facts: EmployerFact[]; dropped: Array<{ claim: string; url: string; why: string }> }
export interface RoleResearchNotes {
  id: string; company: string; job_title: string; standard: string; written_at: string; written_by: string;
  researchable: boolean; summary: string; angle: string; angle_fact_ids: string[]; facts: EmployerFact[];
  lead_with: string[]; gaps: string[]; interview_prep: string[]; digest: string;
}
```

  - `export function employerResearchable(company: string, body: string): { researchable: boolean; why: string }` — false for `NAMELESS_EMPLOYER` (Task 3) names and for an agency advertising for an unnamed client ("on behalf of our client", "our client is", a recruitment name by the `CLIENT` recruitment words).
  - `export async function researchEmployer(route: ModelRoute, ad: RawAd, deps?: FetchDeps): Promise<EmployerFacts | AskFailure>` — one `askWithWebSearch` under `withUsageStep("research", …)` asking for at most eight facts about the employer (news, launches, the team the role sits in, statements by its people), each with a verbatim quote and its URL; every fact goes through `verifyQuote`; a fact whose claim states a figure its quote does not is dropped; the ad's own about-us sentences (`aboutFromAd`) join as `source: "ad"` facts verified against the ad body; at most one fetch per host per second.
  - `export async function loadEmployerFacts(syncRoot: string, company: string): Promise<EmployerFacts | null>`, kept 30 days at `sync/<slug>/employer-facts/<researchFileName(company)>`; `export async function saveEmployerFacts(syncRoot: string, facts: EmployerFacts): Promise<void>`.
  - `export async function notesForRole(route: ModelRoute, input: { ad: RawAd; job: JobOpportunity; facts: EmployerFacts | null; blocks: Array<{ id: string; role: string; text: string }> }): Promise<Omit<RoleResearchNotes, "digest"> | AskFailure>` — the writer model, no search, under `withUsageStep("research", …)`: a one-paragraph judgement, the angle (an argument about the employer's situation resting on `angle_fact_ids`), the blocks to lead with, the gaps (told to Danny, never written into a letter), interview preparation. With no facts it argues from the ad.
  - `export function researchNotesProblems(notes: Omit<RoleResearchNotes, "digest">, ctx: { writableBlockIds: ReadonlySet<string>; personName: string; sotNumbers: ReadonlySet<string> }): string[]` — refuses: a fact with no url or quote; a fact claim or quote in the first person or naming the person; an `angle_fact_ids` id that is not a fact; a `lead_with` id that is not a writable block (`writableBlocks`, `profile-index.ts` 774); a gap or prep line with a number in neither USER.md nor a fact.
  - `export function notesDigest(notes: Omit<RoleResearchNotes, "digest">): string` — sha256, 16 hex, over the content only (`company`, `job_title`, `standard`, `researchable`, `summary`, `angle`, `angle_fact_ids`, `facts`, `lead_with`, `gaps`, `interview_prep`), never `id`, `written_at` or `written_by`. A repost carried to a new id (`carry-reposts.ts`) can then take its notes with it unchanged and keep its documents fresh, instead of paying for research and writing again (Task 16 makes the carry).
  - `export async function landResearchNotes(profile: Profile, notes: Omit<RoleResearchNotes, "digest">): Promise<RoleResearchNotes>` — refuses with `BatchRefused`, else stamps `notesDigest` and writes `sync/<slug>/research-notes/<id>.json` atomically.
  - `export async function loadResearchNotes(syncRoot: string, id: string): Promise<RoleResearchNotes | null>`
  - `export function renderResearchNotes(notes: RoleResearchNotes, context: { otherRoles: Array<{ id: string; title: string; status: string; score: number; sent: boolean }>; blockRoles: ReadonlyMap<string, string>; applyAt: string }): string` — his shape: `# <Company> - <Role> - research notes (<date>)`, the bold judgement, `## Other <Company> roles Seeker has seen`, `## The company` (dated fact bullets, then `- Sources:` links), `## The angle for this application`, `## Evidence to lead with`, `## Gaps (for you; never in the letter)`, `## Interview preparation`, `## How to apply`. It composes headings only.

- [ ] **Step 1: Write the failing tests** (scratch profile as `letter-door-standard.test.ts` builds one; `researchEmployer` with stubbed `fetch` returning the Task 5 fixture and stubbed `FetchDeps` serving the cited pages):

```ts
check("Private Advertiser is not researched", !employerResearchable("Private Advertiser", "x").researchable);
check("an agency for an unnamed client is not", !employerResearchable("Talent International", "on behalf of our client, a major bank").researchable);
const facts = await researchEmployer(route, ad, deps);
check("only facts whose quote is on the page are kept", !("problem" in facts) && facts.facts.every((f) => servedPages.get(f.url)?.includes(f.quote)));
check("an unverifiable fact is dropped by name", !("problem" in facts) && facts.dropped.some((d) => /not on the page/.test(d.why)));
check("a first-person fact is refused", researchNotesProblems({ ...good, facts: [{ ...fact, claim: "I built their search" }] }, ctx).length > 0);
check("an unknown lead_with block is refused", researchNotesProblems({ ...good, lead_with: ["block:nope"] }, ctx).length > 0);
const landed = await landResearchNotes(profile, good);
check("landing stamps a 16-hex digest", /^[0-9a-f]{16}$/.test(landed.digest));
check("the digest ignores the id and the time", notesDigest({ ...good, id: "other", written_at: "2027-01-01T00:00:00Z" }) === landed.digest);
const md = renderResearchNotes(landed, { otherRoles: [], blockRoles: new Map(), applyAt: "https://jobs.lever.co/x" });
for (const h of ["## The company", "## The angle for this application", "## Evidence to lead with", "## Gaps (for you; never in the letter)", "## Interview preparation"]) check(`notes carry "${h}"`, md.includes(h));
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/research-notes.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** the five modules.
- [ ] **Step 4: Run** the test and `npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/research/types.ts pipeline/src/research/employer-facts.ts pipeline/src/research/role-notes.ts pipeline/src/research/notes-markdown.ts pipeline/src/land/research-notes.ts pipeline/test/research-notes.test.ts` — "Employer facts verified on their pages, per-role research notes, their door, and his notes shape".

### Task 9: Employer figures past the numbers check, without loosening it for his own

**Files:**
- Create: `pipeline/src/land/letter-numbers.ts`
- Modify: `pipeline/src/land/cover-letters.ts` (`checkRecord` 56-113, the quality block 143-181), `pipeline/src/cover-letter.ts` (`CoverLetterRecord` and `coerceRecord` 124), `pipeline/src/ai-score.ts` (the three pre-checks at 959-982, 1135-1140, 1367-1372), `pipeline/src/validate.ts` (letter numbers 528-534)
- Test: `pipeline/test/letter-numbers.test.ts` (create)

**Interfaces:**
- Produces:
  - `CoverLetterRecord` gains optional `research_digest?: string`, `employer_facts?: Array<{ id: string; quote: string; url: string }>`, `close_fact_id?: string | null`, `standard?: string`; `coerceRecord` carries them.
  - `export const FIRST_PERSON = /\b(I|I'm|I've|I'd|me|my|mine|we|we've|our|ours|us)\b/` (case-sensitive "I"; "we" and "our" count, because team work is his)
  - `export function employerSentence(sentence: string, employer: string): boolean` — names a distinctive token of the employer (`distinctiveTokens`, `research-company.ts` 167) or "you"/"your", and has no first person.
  - `export interface NumberContext { sotNumbers: ReadonlySet<string>; quoted: ReadonlySet<string>; facts: ReadonlyArray<{ quote: string }>; employer: string }`
  - `export function letterNumberProblems(paragraphs: string[], ctx: NumberContext): string[]` — a number in USER.md or the ad's title passes as today; any other passes only when a fact's quote contains it and its sentence is an `employerSentence`; everything else is refused, naming the number and why.
  - `export async function researchLinkProblems(record: CoverLetterRecord, syncRoot: string): Promise<string[]>` — when `research_digest` is set: the notes file exists with that digest, and every embedded fact is a fact in it with the same quote. A letter without the digest carries no `employer_facts` (refused if it does).
  - The door (`landCoverLetters`) now checks numbers itself, for every letter whatever its route. Until now only `ai-score` and `validate` did; CLAUDE.md said the door did.
  - `validate` reads `record.employer_facts` (stored on the landed letter, so a later regeneration of the notes cannot turn an old letter into an error). Severity stays error.

- [ ] **Step 1: Write the failing tests.**

```ts
const ctx = { sotNumbers: new Set(["100"]), quoted: new Set<string>(), facts: [{ quote: "Acme Data is processing 15 million data transactions a day." }], employer: "Acme Data" };
check("a cited employer figure in an employer sentence passes", letterNumberProblems(["Acme Data processes 15 million data transactions a day, and that scale is the problem."], ctx).length === 0);
check("first person refuses it", letterNumberProblems(["Our platform processes 15 million transactions."], ctx).length === 1);
check("a sentence naming no employer refuses it", letterNumberProblems(["The platform processes 15 million transactions."], ctx).length === 1);
check("an uncited figure is refused", letterNumberProblems(["Acme Data has 400 staff."], ctx).length === 1);
check("his own number still passes", letterNumberProblems(["We reached 100% test coverage."], ctx).length === 0);
check("his own claim with a research figure is refused", letterNumberProblems(["I processed 15 million records."], ctx).length === 1);
// Through the door in a scratch profile: a letter with research_digest matching the notes and the fact embedded lands;
// the same letter with a fact not in the notes is refused; then `validate --profile t` over it exits 0.
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/letter-numbers.test.ts` — expected FAIL.
- [ ] **Step 3: Implement**; the three `ai-score` pre-checks become one call; `validate.ts` calls `letterNumberProblems` with the record's own facts.
- [ ] **Step 4: Run** the test plus `npx tsx test/letter-door-standard.test.ts && npx tsx test/cover-letter-door-title.test.ts && npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/land/letter-numbers.ts pipeline/src/land/cover-letters.ts pipeline/src/cover-letter.ts pipeline/src/ai-score.ts pipeline/src/validate.ts pipeline/test/letter-numbers.test.ts` — "The letter door checks numbers itself, and lets a cited employer figure through only in a sentence about the employer".

### Task 10: The letter: one argument, two or three pieces of evidence, a sourced close

**Files:**
- Modify: `pipeline/src/letter-shapes.ts` (`CLOSE_ARGUES` 84-87 and every shape's slots), `pipeline/src/ai/instructions.ts` (`COVER_LETTER` 272-416: the why-this-employer bullet 393-400, "One piece of evidence per paragraph" 401-406, the close bullet 407-412), `pipeline/src/letter-facts.ts` (`describeLetterFacts` 141-170), `pipeline/src/ai-score.ts` (`employerWords` 1688-1697, `askForLetter` 2028-2120, `letterSchema` 564, `buildLetterRecord` 2418-2497, `reviewRequest` 1712-1761), `pipeline/src/land/cover-letters.ts`, `pipeline/src/apply/auto-review.ts` (`REVIEW_SYSTEM` 257-285)
- Test: `pipeline/test/letter-research.test.ts` (create), `pipeline/test/letter-standard.test.ts`, `pipeline/test/auto-review.test.ts`

**Interfaces:**
- Produces:
  - `CLOSE_ARGUES` removed. `const CLOSE_ON_THE_EMPLOYER` (last slot of every shape): one or two sentences on something recent the employer has done, from the research fact cited as `close_fact_id`, tied to the argument; then, only where the profile records one, his own reason, restated; then the closing sentences given, word for word. With no research, the part of the role's work the evidence connects to, in the ad's words.
  - Second slot of every shape argues the one argument (the notes' `angle`, about the employer's situation) and the strongest evidence under it; the following evidence slots carry the rest, two or three pieces in all. Slot counts unchanged (direct-match 4, transferable 5, early-career 4, gap-forward 4), so the door's count check and `formerSlotCount` stand.
  - `COVER_LETTER`: the "one piece of evidence per paragraph" sentence goes; added: every statement about the employer comes from a research fact cited in `fact_ids`; an employer figure only in a sentence naming the employer, never one about the person; gaps from the notes are never written.
  - `askForLetter(route, ad, index, blocks, job, required?, avoid?, notes?: RoleResearchNotes | null)`: `employerWords` is replaced by `researchSection(notes)` (angle, facts as `F1 … (claim; quote; date; url)`), and the reply schema adds `fact_ids: string[]` and `close_fact_id: string | null`.
  - `buildLetterRecord(args & { notes: RoleResearchNotes | null; factIds: string[]; closeFactId: string | null })` stamps `research_digest`, `employer_facts` (the cited facts), `close_fact_id`, `standard: DOCUMENT_STANDARD` when notes are given.
  - `export function closeAnchored(lastParagraph: string, fact: { quote: string }, sot: string, adTitle: string): boolean` in `land/cover-letters.ts`: at least two distinctive words of the quote (five letters or more, not stop words, not in USER.md, not in the ad's title) appear in the last paragraph. The door refuses a `close_fact_id` that is not anchored, not in `employer_facts`, or set when the notes say not researchable.
  - `REVIEW_SYSTEM`'s letter standard and `reviewRequest`'s research section describe the same structure, with fact ids and URLs.

- [ ] **Step 1: Write the failing tests.**

```ts
for (const shape of Object.values(LETTER_SHAPES)) {
  const last = shape.slots[shape.slots.length - 1];
  check(`${shape.id}'s close is on the employer`, /close_fact_id/.test(`${last?.argues} ${last?.evidence}`));
  check(`${shape.id} no longer carries the fixed close`, !shape.slots.some((s) => /evidence above connects to, in the ad's own words, or --/.test(s.argues)));
}
check("the instruction no longer asks for one piece of evidence per paragraph", !/One piece of evidence\s+per paragraph/.test(COVER_LETTER));
// Door, scratch profile with landed notes (fact F2 quote "launched a global partner program for its data and AI governance technology"):
check("a close anchored on F2 lands", await lands({ ...letter, close_fact_id: "F2", paragraphs: [...p3, "Acme Data has just launched a global partner program for its data and AI governance technology, which widens who depends on that governance. Thank you for considering my application. I would be glad to talk about the role."] }));
check("a close that never mentions F2 is refused", await refused({ ...letter, close_fact_id: "F2" }, /not anchored/));
check("a close fact on an unresearchable role is refused", await refused({ ...unresearchableLetter, close_fact_id: "F1" }, /no research/));
check("a stale digest is refused", await refused({ ...letter, research_digest: "0000000000000000" }, /changed/));
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/letter-research.test.ts` — expected FAIL.
- [ ] **Step 3: Implement**; `writeMissingLetters` and `rewriteFailingDocuments` pass `notes` when `loadResearchNotes` finds them, else null.
- [ ] **Step 4: Run** the test plus `npx tsx test/letter-standard.test.ts && npx tsx test/letter-door-standard.test.ts && npx tsx test/auto-review.test.ts && npx tsx test/letters-only-candidates.test.ts && npm run typecheck` (update expectations that quoted the old close) — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/letter-shapes.ts pipeline/src/ai/instructions.ts pipeline/src/letter-facts.ts pipeline/src/ai-score.ts pipeline/src/land/cover-letters.ts pipeline/src/apply/auto-review.ts pipeline/test/letter-research.test.ts pipeline/test/letter-standard.test.ts pipeline/test/auto-review.test.ts` — "A letter makes one argument about the employer, with two or three pieces of evidence and a close on something it has done".

### Task 11: The resume: a summary for the role, five to eight projects, page one from his examples, his headline, plain skills

**Files:**
- Modify: `pipeline/src/ai/instructions.ts` (`RESUME_BODY` 112-262: summary 129-135, SKILLS 161-166, page 178-192), `pipeline/src/role-families.ts` (page plans 110-244, `EARLY_CAREER_GUIDANCE` 432-444, `roleGuidance` SKILLS line 466, `educationFirstOrder` 514-521), `pipeline/src/scoring/resume.ts` (`PROGRAMME_TITLE` 207 exported, `resumeHeadline` 227-239), `pipeline/src/scoring/profile-index.ts` (held titles), `pipeline/src/ai-score.ts` (`headlineFor` 1888, `askForResume` 1944-2025), `pipeline/src/land/document-quality.ts` (`resumeDocumentProblems` 1038, length message 1092-1099), `pipeline/src/land/evaluations.ts` (research digest check), `pipeline/src/types.ts` (`JobOpportunity`), `pipeline/src/refresh-resume-sections.ts` (`refreshBody` 125-175)
- Test: `pipeline/test/resume-standard.test.ts` (create), `pipeline/test/ai-route-headline.test.ts`, `pipeline/test/headline-at-the-door.test.ts`, `pipeline/test/resume-page-one.test.ts`

**Interfaces:**
- Produces:
  - `JobOpportunity.research_digest?: string` and `documents_standard?: string`. `checkEntry` returns the batch's own job object and the record at `land/evaluations.ts` 391 spreads it, so both fields reach the written evaluation; the new check is what makes them honest: `landEvaluations` refuses an entry whose `research_digest` does not match `research-notes/<id>.json`, because nothing may stamp a research marker onto a document not written from those notes. Step 1 asserts the fields survive landing.
  - `export function heldTitles(index: Pick<ProfileIndex, "blocks">): string[]` — the title part of each `experience` block's Role line.
  - `resumeHeadline(adTitle: string, company: string, role: { family: string | null }, general: string, held?: readonly string[]): string` — a held title whose family is software, when the ad's family is software or it is a data role titled engineer or developer; otherwise the recorded general headline; with no general headline, `targetTitle` as before. Never the ad's own title when a general headline exists. All three callers pass `heldTitles(index)`: `ai-score.ts` 1890 (`headlineFor`), `refresh-resume-sections.ts` 153, and the deterministic builder at `scoring/resume.ts` 479. `headlineProblem` (guardrail 6, an error in validate) is untouched.
  - `RESUME_BODY`: PROFESSIONAL SUMMARY of two or three sentences written for this role, every clause resting on a block given, the education lines or a recorded summary; availability and work rights only as recorded. PROJECTS: five to eight, chosen around THE ARGUMENT, one or two bullets each. SKILLS: two or three plain lines with no labels, the ad's tools first, only from the skills list or a block. Which paid roles appear and whether LEADERSHIP appears follow the example resume for this kind of role.
  - Page plans: software keeps only paid roles in software or technology and no LEADERSHIP; data keeps the technical paid roles, an older role only where the example for this reader has one; finance, insurance, client and operations keep every paid role; PROJECTS "five to eight". No page plan names an employer (role-families.ts may say nothing about a candidate). `roleGuidance`'s "Group SKILLS as" becomes "SKILLS: two or three plain lines; lead with: …".
  - `educationFirstOrder` adds LEADERSHIP for an early-career reader only when the family is not software, or the title is a programme (`PROGRAMME_TITLE`).
  - `export function summaryProblems(resume: string, record: string): string[]` — a summary sentence with `bulletGrounding` share under 0.6 and three or more missing words. Run by `resumeDocumentProblems` only when called with `{ fresh: true }` (the door passes it when the entry carries `research_digest`), so score-time resumes and validate are unaffected. The length message says "five to eight projects with one or two bullets each".
  - `askForResume(route, ad, index, blocks, job, avoid?, notes?: RoleResearchNotes | null)` adds THE ARGUMENT (angle, lead_with) when notes are given.
  - `refreshBody(text, index, markdown, ad, job?: Pick<JobOpportunity, "research_digest"> | null)` leaves PROFESSIONAL SUMMARY alone when `research_digest` is set; the headline and EDUCATION are still refreshed.

- [ ] **Step 1: Write the failing tests.**

```ts
const held = ["Software Engineer", "Technology & Operations Coordinator", "Operations Support & Packer", "Sales Consultant"];
const general = "Computer Science and Actuarial Studies Graduate";
check("a software role gets the title he held", resumeHeadline("Graduate Software Engineer", "Acme Data", { family: "software" }, general, held) === "Software Engineer");
check("an AI engineer role does too", resumeHeadline("AI Engineer, AI Services", "Westpac", { family: "data" }, general, held) === "Software Engineer");
check("a graduate programme gets the general headline", resumeHeadline("Graduate Program", "HUB24", { family: null }, general, held) === general);
check("a data analyst role gets the general headline", resumeHeadline("Workforce Data Analyst", "NDIA", { family: "data" }, general, held) === general);
check("a customer role is never his old sales title", resumeHeadline("Equities Customer Representative", "AUSIEX", { family: "client" }, general, held) === general);
check("software early-career gets no LEADERSHIP", !resumeSectionOrder(classifyRole("Graduate Software Engineer", "", ""))?.includes("LEADERSHIP"));
check("a graduate programme may", resumeSectionOrder(classifyRole("2027 Graduate Program - Actuarial", "", ""))?.includes("LEADERSHIP") === true);
check("an invented summary clause is refused on a fresh resume", summaryProblems(resumeWithSummary("Led a team of twelve engineers at a bank."), sot).length === 1);
check("a refresh leaves a fresh summary alone", refreshBody(fresh, index, sot, ad, { research_digest: "abcd1234abcd1234" }).summary === false);
check("and still replaces an old one", refreshBody(old, index, sot, ad, null).summary === true);
// landEvaluations refuses research_digest "0000000000000000" with no matching notes, and an entry
// carrying the landed notes' digest is written with research_digest and documents_standard intact.
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/resume-standard.test.ts` — expected FAIL.
- [ ] **Step 3: Implement**; update `ai-route-headline.test.ts`, `headline-at-the-door.test.ts` and `resume-page-one.test.ts` expectations that asserted the ad-derived headline or LEADERSHIP on software graduate resumes, each with a comment naming 18 October.
- [ ] **Step 4: Run** the four tests, `npx tsx test/resume-quality.test.ts && npx tsx test/document-quality.test.ts && npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/ai/instructions.ts pipeline/src/role-families.ts pipeline/src/scoring/resume.ts pipeline/src/scoring/profile-index.ts pipeline/src/ai-score.ts pipeline/src/land/document-quality.ts pipeline/src/land/evaluations.ts pipeline/src/types.ts pipeline/src/refresh-resume-sections.ts pipeline/test/resume-standard.test.ts pipeline/test/ai-route-headline.test.ts pipeline/test/headline-at-the-door.test.ts pipeline/test/resume-page-one.test.ts` — "Resumes in his October style: a summary for the role, five to eight projects, his own headline and plain skills".

### Task 12: Exemplars from his 14–15 October applications, staged and checked for him to install

**Files:**
- Create: `pipeline/src/stage-exemplars.ts`
- Modify: `pipeline/src/ai/exemplars.ts` (`parseExemplar` 40, `pickExemplars` 75), `pipeline/src/ai-score.ts` (the two `pickExemplars` calls). No npm script: `pipeline/package.json` carries another session's uncommitted hunk and interactive staging is unavailable here, so the tools added in Tasks 12, 13 and 19 run as `npx tsx src/<file>.ts`.
- Test: `pipeline/test/stage-exemplars.test.ts` (create), `pipeline/test/exemplars.test.ts`

**Interfaces:**
- Produces:
  - Exemplar header gains optional `level: graduate-programme | early-career | other`; `pickExemplars(all, kind, family, level?)` prefers family and level, then family, then level, then any.
  - `export function foreignTokens(researchNotesMd: string, company: string, sot: string): Set<string>` — the company's distinctive tokens, plus capitalised words and figures in his research notes that USER.md does not contain.
  - `export function sanitiseLetter(paragraphs: string[], target: { company: string; title: string }, foreign: ReadonlySet<string>): { paragraphs: string[]; replaced: number; wholeParagraphSlots: number[] }` — the employer's name becomes `[Employer]`, the advertised title `[the advertised title]`, and a sentence carrying a foreign token becomes `[a recent fact about the employer, from its research notes]`. A paragraph left as nothing but slots is reported, because a slot standing as a whole line is what an old exemplar taught the writer to copy.
  - `export function sanitiseResume(text: string, index: ProfileIndex, foreign: ReadonlySet<string>): string` — `removeLeftOffEntries` (`refresh-resume-sections.ts` 77, which drops `block:jobautoapp` entries), a sentence naming a leave-off block's signature or a foreign token removed.
  - CLI `--from "<your-vault>/Applications" --folders <folder>,<folder>,... --out <dir>` writes `letter-<family>-<n>.txt` and `resume-<family>-<n>.txt` with headers (`family` from `classifyRole`, `general` for a programme or a title in no family; `level`; `source: <title> application, sent <date>`, never the employer) and `tokens.json`; it refuses to stage any file with a whole-paragraph slot.
  - CLI `--check <dir> --profile danny` (run on the Pi, against the Pi's USER.md): every file parses, no token from `tokens.json` remains, no whole-paragraph slot, resumes pass `resumeQualityProblems` and `resumeDocumentProblems`, letters pass `letterDocumentProblems`; non-zero exit on any failure.

- [ ] **Step 1: Write the failing tests.**

```ts
const foreign = foreignTokens("CEO **Pat Founder** ... acquired **Redactive** ... 15 million+", "Acme Data", sotText);
check("research words are foreign", foreign.has("Redactive") && foreign.has("Founder"));
const s = sanitiseLetter(["I am applying for the Graduate Software Engineer program in Sydney.", "Acme Data's argument, that you cannot govern AI without first governing your data, matches the constraints I have set on my own projects. Side-Project runs its LLM features locally."], { company: "Acme Data", title: "Graduate Software Engineer" }, foreign);
check("no employer name survives", !s.paragraphs.join(" ").includes("Acme Data"));
check("his own sentence about Side-Project survives", s.paragraphs[1]?.includes("Side-Project") === true);
check("no paragraph is wholly slots", s.wholeParagraphSlots.length === 0);
check("JobAutoApp entries are removed", !sanitiseResume(resumeWithJobAutoApp, index, foreign).includes("JobAutoApp"));
check("a programme exemplar is picked for a programme", pickExemplars([softwareLetter, programmeLetter], "letter", null, "graduate-programme")[0]?.level === "graduate-programme");
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/stage-exemplars.test.ts && npx tsx test/exemplars.test.ts` — expected FAIL.
- [ ] **Step 3: Implement**, then run the staging on the workstation into `<your-vault>/Applications/_Templates/seeker-exemplars-2026-10-18/` and read every staged file once. Do not install; Task 25 lists the install for Danny.
- [ ] **Step 4: Run** both tests and `npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/stage-exemplars.ts pipeline/src/ai/exemplars.ts pipeline/src/ai-score.ts pipeline/test/stage-exemplars.test.ts pipeline/test/exemplars.test.ts` — "Exemplars staged from his 14-15 October applications, sanitised and checked, for him to install".

### Task 13: Motivation lines drafted from the reasons his sent letters give

**Files:**
- Create: `pipeline/src/motivation-draft.ts`
- Modify: `pipeline/src/land/document-quality.ts` (export `motiveStems` and add `restatesLine`, beside `wantsToLearn` 690)
- Test: `pipeline/test/motivation-draft.test.ts` (create)

**Interfaces:**
- Produces:
  - `export function motiveStems(text: string): Set<string>`; `export function restatesLine(sentence: string, lines: readonly string[], share?: number): boolean` (default 0.6, the share `wantsToLearn` uses).
  - `export function reasonSentences(paragraphs: string[]): string[]` — sentences giving his reason ("is the kind of start I want", "I want", "I would like", "draws me", "appeals to me", "why I applied").
  - `export interface DraftLine { family: RoleFamilyId; line: string; sources: Array<{ file: string; sentence: string }> }`
  - `export function parseDraft(markdown: string): DraftLine[]`
  - `export function checkDraft(lines: DraftLine[], employers: ReadonlyMap<string, string>): string[]` — each line restates at least one of its own source sentences, names no employer from its sources, has no number, is one or two sentences, and its family is one of software, data, finance, insurance.
  - CLI `--from "<your-vault>/Applications" [--since 2026-10-01]` prints candidates by family (from each `<Name>-Cover-Letter-*.json` by `classifyRole` of its title and company); `--check <draft.md> --from …`; `--installed --profile danny` prints what `motivationLines(sot)` (`letter-facts.ts` 68) reads.
  - The draft file `<your-vault>/Applications/_Templates/motivation-lines-2026-10-18.md`: one `- Motivation, for <family> roles: <line>` per family his letters give a reason for, each followed by indented `source:` lines quoting the sentences used. A family with no reason in his letters gets no line, and the file says so.

- [ ] **Step 1: Write the failing tests.**

```ts
const rp = ["…", "Four rotations across engineering and customer-facing teams is the kind of start I want, ending in a junior engineering role on a product regulated organisations depend on. Thank you for considering my application."];
check("his reason is found", reasonSentences(rp).length === 1);
const good: DraftLine = { family: "software", line: "Rotations across engineering and customer-facing teams are the kind of start I want, ending in a junior engineering role on a product organisations depend on.", sources: [{ file: "Acme Data/…json", sentence: reasonSentences(rp)[0] ?? "" }] };
check("a line restating its source passes", checkDraft([good], new Map([["Acme Data/…json", "Acme Data"]])).length === 0);
check("a line naming the employer fails", checkDraft([{ ...good, line: `${good.line} Acme Data is where I want it.` }], new Map([["Acme Data/…json", "Acme Data"]])).length === 1);
check("a line his sources do not support fails", checkDraft([{ ...good, line: "I have always wanted to work in cyber security." }], new Map()).length === 1);
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/motivation-draft.test.ts` — expected FAIL.
- [ ] **Step 3: Implement**, run the extraction over the vault, write the draft file from his sentences (each line is his words with the employer taken out, one per family), and run `--check` on it until it passes. Do not install it; Task 25 lists the install and the lines go back to him in the final report.
- [ ] **Step 4: Run** the test and `npx tsx test/letter-standard.test.ts && npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/motivation-draft.ts pipeline/src/land/document-quality.ts pipeline/test/motivation-draft.test.ts` — "Motivation lines are drafted only from reasons his own letters give, and checked against them".

### Task 14: One list of local gates for the autopilot and the writer

No behaviour change for the autopilot: the loop's local checks move into one function, so the prepare step (Task 15) chooses exactly the roles the autopilot would reach.

**Files:**
- Create: `pipeline/src/apply/local-gates.ts`
- Modify: `pipeline/src/apply/autopilot.ts` (`ApplyabilityVerdict` 67-90 moves, `loopWillSkip` 837-846, the loop's local checks 936-1065 and 1142-1153)
- Test: `pipeline/test/local-gates.test.ts` (create)

**Interfaces:**
- Produces:
  - `export interface LocalGateContext { ledger: Ledger; mailbox: MailboxApplication[]; policy: ProfilePolicy; now: Date; blocked: ReadonlySet<string>; applyability: ReadonlyMap<string, ApplyabilityVerdict>; commercialYears: number; remembered: ReadonlyMap<string, RememberedRefusal>; bankDigest: string | null; held: readonly HeldApplication[] }`
  - `export type LocalSkip = Pick<CandidateOutcome, "outcome" | "reason" | "refusals" | "bank_digest" | "refused_at">`
  - `export function localSkip(candidate: Candidate, ctx: LocalGateContext): LocalSkip | null` — in the loop's order: blocklist, link-out, stale ad, duplicate, mailbox duplicate, same employer (Task 3), years gate, instructions hold, remembered refusal. Quarantine, the letter, the document checks and the review stay in the loop: they are run state or document gates.
  - `export async function chooseForDocuments(input: { profile: Profile; syncRoot: string; now?: Date }): Promise<{ chosen: Candidate[]; remaining: number; skipped: Record<string, number> }>` in `autopilot.ts` — policy, ledger (unreadable stops it, as in the run), mailbox, `readCandidates`, the no-form memory, closed ids from `deadIds` (`work-list.ts` 249), then `localSkip`; returns the first `remaining = cap - countOnDay(...)` in `candidateOrder`. No browser.

- [ ] **Step 1: Write the failing tests.**

```ts
check("a blocklisted employer is skipped first", localSkip(c({ company: "Acme" }), ctx({ blocked: new Set(["acme"]), ledger: sentTo("Acme") }))?.outcome === "skipped_blocklist");
check("an employer sent to last week is held", localSkip(c({ company: "Acme Recruitment" }), ctx({ ledger: sentTo("Acme Recruitment", "2026-10-15") }))?.outcome === "skipped_same_employer");
check("a clean candidate passes", localSkip(c({}), ctx({})) === null);
// chooseForDocuments in a scratch profile: dailyCap 8, six ledger entries today, five eligible roles -> two chosen, in candidateOrder.
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/local-gates.test.ts` — expected FAIL.
- [ ] **Step 3: Implement**; the loop calls `localSkip` and `say`s its outcome; `loopWillSkip` becomes `localSkip(c, ctx) !== null || unreviewed(c)`. Confirm `autopilot.ts` has no top-level side effect before `ai-score.ts` imports it (Task 15).
- [ ] **Step 4: Run** the new test and every autopilot test: `npx tsx test/drive-duplicate-gate.test.ts && npx tsx test/held-ads.test.ts && npx tsx test/quarantine.test.ts && npx tsx test/honesty-memory.test.ts && npx tsx test/no-form-memory.test.ts && npx tsx test/employer-cooldown.test.ts && npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/apply/local-gates.ts pipeline/src/apply/autopilot.ts pipeline/test/local-gates.test.ts` — "The autopilot's local gates are one function, so the writer can choose what the autopilot would reach".

### Task 15: `score:ai --prepare`: research, write and review the chosen roles inside the ceiling

**Files:**
- Modify: `pipeline/src/ai-score.ts` (`AiScoreOptions` 194-236, `readOptions` 243, `runAiScoring` 749-862, `rewriteFailingDocuments` 1179, `reviewWaiting` 1435, the lock label 2519-2523)
- Test: `pipeline/test/prepare.test.ts` (create), `pipeline/test/helpers/model-stub.ts` (create)

**Interfaces:**
- Produces:
  - `AiScoreOptions.prepare?: boolean` (`--prepare`) and `forPerson?: boolean` (`--for-person`, set only by Task 19).
  - `async function prepareDocuments(profile: Profile, options: AiScoreOptions, route: ModelRoute, index: ProfileIndex, blocks: BlockView[]): Promise<void>` — api-key only (otherwise it says so and writes nothing). Ids are `options.ids`, or `chooseForDocuments` (Task 14) limited by `--limit`. Per role, in order, each paid call first asking `allows(await writingBudget(...), CALL_ESTIMATE_USD[kind])` and stopping the run when it would exceed ("today's research and writing budget is spent ($X of $5); N role(s) wait"):
    1. Employer facts: `loadEmployerFacts`, else `researchEmployer` when `employerResearchable`, then `saveEmployerFacts`; notes from `notesForRole`; `landResearchNotes`.
    2. Resume on `WRITER` (the stronger model) via `askForResume(..., notes)`, `withTargetTitle`, `inspectBatch`, asked again once with the refusal's reasons; stamps `research_digest`, `documents_standard`, `resume_written_by`; `landEvaluations(..., { keepEvaluation: true })`.
    3. Letter when `wantsLetter(job, CONFIG.coverLetterThreshold)`: `askForLetter(..., notes)`, `buildLetterRecord` with the notes, asked again up to twice with reasons; `landCoverLetters`.
    4. Unless `forPerson`, the reviewer over this id only (the `reviewWaiting` loop). Review calls are labelled `review`; its rewrites run through `rewriteFailingDocuments`, which now passes the notes, keeps the research digest, and asks the budget before each write.
  - **A role whose documents are already fresh is never written again.** Steps 1-3 run only when `freshDocuments(syncRoot, id, needsLetter)` (Task 16 adds it; until then a local check of the same three digests) is false; a fresh role goes straight to step 4. Without this, a role the reviewer would not approve is chosen every cycle and pays for research and two documents each time, and one stubborn role spends the day's $5 while the rest wait.
  - When prepare drives the review it honours `alreadyTried(attempts, id, digest)` (`auto-review.ts` 252) instead of the explicit-id retry `reviewWaiting` gives a person (`ai-score.ts` 1456-1481), so documents the reviewer gave up on are not reviewed again until they change.
  - A role that ends without approved documents today (refused at a door twice, not approved after three reviews, or reviewed out) is recorded in `sync/<slug>/prepare-attempts.json` (`{ [id]: { day: string; outcome: string; notes_digest: string | null } }`) and not chosen again that day.
  - `--dry-run` prints the chosen ids, the budget and the estimate, and calls nothing.
  - `reviewWaiting` without explicit ids now reviews only roles whose documents are fresh (`freshDocuments`, Task 16); until Task 16 lands it is unchanged.
  - Lock label `"ai-score --prepare"`.
  - `test/helpers/model-stub.ts`: `export function stubModel(replies: { research: unknown; notes: unknown; resume: string; letter: unknown; review: unknown }, pages: ReadonlyMap<string, string>): { restore: () => void; calls: string[] }` — routes `globalThis.fetch` by URL and system prompt, and serves the cited pages; used again by Tasks 16 and 19.

- [ ] **Step 1: Write the failing tests** (scratch profile, `stubModel`):

```ts
await runAiScoring(profile, { prepare: true, ids: ["acme"], dryRun: false, rescore: false });
const notes = await loadResearchNotes(syncRoot, "acme");
const job = JSON.parse(await readFile(join(syncRoot, "jobs", "acme.json"), "utf8")) as JobOpportunity;
const letter = JSON.parse(await readFile(join(syncRoot, "cover-letters", "acme.json"), "utf8")) as CoverLetterRecord;
check("notes landed", notes !== null);
check("the resume carries the notes' digest", job.research_digest === notes?.digest && job.documents_standard === DOCUMENT_STANDARD);
check("the resume was written by the writer model", job.resume_written_by === "api-key:gpt-5.5");
check("the letter carries the digest", letter.research_digest === notes?.digest);
check("a review approval was recorded", reviewMatches(await readReviews(syncRoot), "acme", await documentDigest(syncRoot, "acme")));
check("calls were labelled research, write and review", ["research", "write", "review"].every((s) => usageSteps.includes(s)));
// A second role, "beta", whose stubbed reviewer answers "revise" every round (its rewrites land and are fresh):
await runAiScoring(profile, { prepare: true, ids: ["beta"], dryRun: false, rescore: false });
check("a role the reviewer gave up on is out for the day", JSON.parse(await readFile(join(syncRoot, "prepare-attempts.json"), "utf8")).beta?.day === today);
check("and is not chosen again today", !(await chooseForDocuments({ profile, syncRoot })).chosen.some((c) => c.id === "beta"));
const mark = usageSteps.length;
await runAiScoring(profile, { prepare: true, ids: ["acme", "beta"], dryRun: false, rescore: false });
check("fresh roles are not researched or written again", usageSteps.slice(mark).filter((s) => s === "research" || s === "write").length === 0);
check("and beta's documents are not reviewed again until they change", usageSteps.slice(mark).filter((s) => s === "review").length === 0);
// With a usage file already at $4.80 for write: nothing is called and the run says the budget is spent.
// --dry-run: no ai-usage line is added.
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/prepare.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** as listed.
- [ ] **Step 4: Run** the test plus `npx tsx test/auto-review.test.ts && npx tsx test/letters-only-candidates.test.ts && npx tsx test/model-run-lock.test.ts && npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/ai-score.ts pipeline/test/prepare.test.ts pipeline/test/helpers/model-stub.ts` — "score:ai --prepare researches, writes and reviews only the roles the autopilot would reach, inside the daily ceiling".

### Task 16: The autopilot sends only fresh documents, and the cycles prepare instead of writing letters

This is the switch. It lands in one commit so no deploy has the gate without the step that satisfies it.

**Files:**
- Create: `pipeline/src/research/fresh.ts`
- Modify: `pipeline/src/apply/autopilot.ts` (the loop before `skipped_no_letter` 1094-1106, `loopWillSkip`, `CandidateOutcome`), `pipeline/src/apply/autopilot.ts` `chooseForDocuments` (skip fresh and approved), `pipeline/src/ai-score.ts` (`reviewWaiting` work list), `pipeline/src/carry-reposts.ts` (before the landings at 228 and 243), `server/src/worker-bundle.ts` (`BundleRole`, `buildWorkerBundle` 130), `desktop/src/core/bundle.ts` (`writeApplyBundle` 63), `scripts/pi-apply-cycle.sh` (111-132), `scripts/pi-daily.sh` (379-384), `scripts/pi-skill-apply.sh` (305-307, 320-322)
- Test: `pipeline/test/prepare-to-send.test.ts` (create; Review Focus 1), `pipeline/test/apply-cycle-script.test.ts`, `pipeline/test/skill-apply-fallback.test.ts`, `pipeline/test/carry-reposts.test.ts`, `server/test/worker-bundle-research.test.ts` (create)

**Interfaces:**
- Produces:
  - `export type Freshness = { fresh: true } | { fresh: false; why: string }`
  - `export async function freshDocuments(syncRoot: string, id: string, needsLetter: boolean): Promise<Freshness>` — notes exist with `standard === DOCUMENT_STANDARD`; the evaluation's `research_digest` equals the notes' digest; a resume text exists; when a letter is needed, the generated letter's `research_digest` equals it too. A letter Danny edited counts as his and passes on its edit.
  - Outcome `"skipped_needs_documents"`, before the letter check: "written before research, or for notes that have since changed; the next prepare writes fresh ones". `loopWillSkip` includes it, so the closed-ad sweep does not load such pages.
  - `chooseForDocuments` leaves out roles that are fresh and approved, and roles in today's `prepare-attempts.json`.
  - `documentFaults` (`autopilot.ts` 1513) is exported as `export async function documentFaultsFor(profile: Profile, syncRoot: string, id: string): Promise<string[]>` (loading its own quality context), so the test runs the autopilot's own document rules rather than a copy.
  - `BundleRole.research_notes: unknown | null`; the desktop bundle writes `research-notes/<id>.json` (cleared and rewritten like `jobs/`), so a laptop's autopilot reads the same freshness.
  - `carry-reposts.ts` copies `research-notes/<old>.json` to the new id (the id changed, the content-only digest unchanged) before it lands the carried evaluation and letter, so a carried role stays fresh rather than being researched and written again; the letter door's research link check (Task 9) then finds the notes under the new id.
  - `pi-apply-cycle.sh`: the `research --limit 15` step and the `--letters-only` step go; the `--review` step becomes `score:ai -- --profile "$SLUG" --prepare` (keeping `REVIEW_MAX_MINUTES`), after the mailbox and before `render --stale --sendable --reviewed`. `pi-daily.sh`: `step "research"` goes and `step "review"` becomes `step "prepare"` with `--limit 3`: a prepared role takes about five minutes (a search, the verifying fetches, two writes, up to three review rounds), the morning run already reaches its four-hour limit, and the four daytime cycles prepare the rest. `pi-skill-apply.sh`: the two `--letters-only` fallbacks go (its own claude-written letters are old style and are no longer sent).

- [ ] **Step 1: Write the failing tests.**

```ts
// prepare-to-send.test.ts: scratch profile, stubModel, policy with requireReview true.
await runAiScoring(profile, { prepare: true, ids: ["acme"], dryRun: false, rescore: false });
check("the documents are fresh", (await freshDocuments(syncRoot, "acme", true)).fresh);
check("no local gate stops it", localSkip(candidate, await gateContext(profile)) === null);
check("no document rule stops it", (await documentFaultsFor(profile, syncRoot, "acme")).length === 0); // export documentFaults as documentFaultsFor
check("the review covers these documents", reviewMatches(await readReviews(syncRoot), "acme", await documentDigest(syncRoot, "acme")));
check("chooseForDocuments does not choose it again", !(await chooseForDocuments({ profile, syncRoot })).chosen.some((c) => c.id === "acme"));
// An old-style role (no research_digest) is reported skipped_needs_documents and is chosen.

// apply-cycle-script.test.ts, replacing the letters-only and review checks:
check("no letters-only pass in the cycle", !script.includes("--letters-only"));
check("no research step in the cycle", !/npm run --silent research\b/.test(script));
check("every score:ai call is --prepare", scoreCalls.every((line) => line.includes("--prepare")));
check("liveness, then prepare, then render, then the autopilot", at("npm run --silent liveness") < at("--prepare") && at("--prepare") < at("--stale --sendable") && at("--stale --sendable") < at("--autopilot"));
check("the morning prepares at most three", /step "prepare"[^\n]*--prepare --limit 3/.test(read("scripts/pi-daily.sh")));
// carry-reposts.test.ts: a carried role with notes lands under the new id with its notes copied, and freshDocuments(new id) is fresh.
// server worker-bundle-research.test.ts: a role with notes carries them; one without carries null.
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/prepare-to-send.test.ts && npx tsx test/apply-cycle-script.test.ts && npx tsx test/skill-apply-fallback.test.ts`; `cd server && npx tsx test/worker-bundle-research.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** as listed; the scripts keep LF line endings (a CRLF script killed the nightly for six days).
- [ ] **Step 4: Run** the four tests, `cd pipeline && node test/run-unit.mjs && npm run typecheck`, `cd server && node test/run-unit.mjs`, and `cd desktop && npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/research/fresh.ts pipeline/src/apply/autopilot.ts pipeline/src/ai-score.ts pipeline/src/carry-reposts.ts server/src/worker-bundle.ts desktop/src/core/bundle.ts scripts/pi-apply-cycle.sh scripts/pi-daily.sh scripts/pi-skill-apply.sh pipeline/test/prepare-to-send.test.ts pipeline/test/apply-cycle-script.test.ts pipeline/test/skill-apply-fallback.test.ts pipeline/test/carry-reposts.test.ts server/test/worker-bundle-research.test.ts` — "The autopilot sends only documents written from current research, and every cycle prepares them just in time".

### Task 17: "Why do you want this role" on SEEK Quick Apply, from his own line, through a door

**Files:**
- Create: `pipeline/src/land/form-answers.ts`
- Modify: `pipeline/src/apply/match.ts` (`NEVER_MATCH` motivation entry 104-107 stays; a carve-out before the check at 1871; `MatchContext` 1758), `pipeline/src/apply/types.ts` (`PlannedField` 196-247), `pipeline/src/apply/plan.ts` (`buildPlan` 201, `BuildPlanInput`), `pipeline/src/apply/autopilot.ts` (the `buildPlan` call 1172-1184; the remembered-refusal check), `pipeline/src/apply/consent.ts` (54, the text at 76), `server/src/apply-consent.ts` (mirror 28-32), `pipeline/src/ai-score.ts` (`prepareDocuments` writes the answer)
- Test: `pipeline/test/motivation-answers.test.ts` (create; Review Focus 4), `pipeline/test/apply-consent.test.ts`, `server/test/apply-consent-drift.test.ts`

**Interfaces:**
- Produces:
  - `export interface FormAnswer { id: string; kind: "why-this-role"; answer: string; family: RoleFamilyId; motivation_line: string; employer_facts: Array<{ id: string; quote: string; url: string }>; research_digest: string; written_by: string; written_at: string }`
  - `export function formAnswerProblems(a: FormAnswer, ctx: { doc: DocumentContext; recordedLine: string | null; numbers: NumberContext; quoted: string }): string[]` — refuses: no recorded line for the family, or a line other than the one recorded; an answer that does not restate it (`restatesLine`); more than four sentences or 700 characters; a tell; a gap statement or `wantsToLearn`; an unrecorded standing fact; `letterNumberProblems`; any sentence that neither restates the line nor is an `employerSentence` about a cited fact.
  - `export async function landFormAnswer(profile: Profile, a: FormAnswer): Promise<void>` → `sync/<slug>/form-answers/<id>.json`; `export async function loadFormAnswer(syncRoot: string, id: string): Promise<FormAnswer | null>`.
  - `export const MOTIVATION_QUESTION = /\bwhy\s+(?:do|would)\s+you\s+(?:want|like|wish)\s+to\s+(?:work|join|apply)\b|\bwhy\s+(?:are\s+you|you're)\s+(?:interested|applying)\b|\bwhat\s+(?:interests|attracts|draws)\s+you\s+(?:to|about)\s+(?:this|the|our)\s+(?:role|position|job|company|team|opportunity)\b/i` — "tell us about" is not in it.
  - `MatchContext.writtenMotivation?: { answer: string; written_by: string }`; in `resolveField`, before `NEVER_MATCH`: a free-text field whose label matches `MOTIVATION_QUESTION` with `writtenMotivation` set returns `{ ...field, answer_key: null, value: answer, written_by }`. The value is part of the plan and its hash; it is never a `supplied` resolution, which the authorise endpoint refuses for a policy.
  - `PlannedField.written_by?: string`.
  - `BuildPlanInput.writtenMotivation?: { answer: string; written_by: string }`, applied only when the form read is `seek-dom`.
  - `APPLY_CONSENT_VERSION = "2026-10-18.1"` in both files; "WHAT IT WILL NOT DO" gains: on a SEEK Quick Apply form only, a "why do you want this role" question is answered from the reason you recorded for that kind of role and what the employer has published about itself, and every other held-back question stays held back. `export const MOTIVATION_ANSWERS_SINCE = "2026-10-18.1"` and `export function consentCovers(consent: ApplyConsent | null, since: string): boolean` (granted, not withdrawn, `version >= since`).
  - The autopilot passes `writtenMotivation` only when `consentCovers(policy.consent, MOTIVATION_ANSWERS_SINCE)` and the answer's `research_digest` matches the role's notes. A remembered honesty refusal whose refusals are all `unresolved_field` on a `MOTIVATION_QUESTION` label no longer holds once a form answer for that role was written after `refused_at`.
  - `prepareDocuments` writes the answer (budget kind `answer`, step `write`) when the family has a recorded line and `forPerson` is not set.

- [ ] **Step 1: Write the failing tests.**

```ts
const answer = { answer: "I want a junior engineering role on a product organisations depend on. Xero's search rebuild is that kind of product.", written_by: "api-key:gpt-5.5" };
const field = (question: string, input_type = "textarea"): PlannedField => ({ question, input_type, required: true, answer_key: null });
check("SEEK free text is answered", matchField(field("Why do you want to work for Xero?"), bank, [], { writtenMotivation: answer }).value === answer.answer);
check("and records who wrote it", matchField(field("Why do you want to work for Xero?"), bank, [], { writtenMotivation: answer }).written_by === "api-key:gpt-5.5");
check("a behavioural question stays held", matchField(field("Tell us about a time you resolved a conflict"), bank, [], { writtenMotivation: answer }).blocked_by === "operator_only");
check("a select stays unanswered", matchField(field("Why do you want to work for Xero?", "select"), bank, [], { writtenMotivation: answer }).value === undefined);
check("with no answer it stays held", matchField(field("Why do you want to work for Xero?"), bank, [], {}).blocked_by === "operator_only");
// buildPlan with a Greenhouse fixture form and writtenMotivation: the field stays operator_only.
check("an older consent does not cover it", !consentCovers({ granted_at: "2026-09-22T00:00:00Z", version: "2026-08-26.1", wording_sha: "x" }, MOTIVATION_ANSWERS_SINCE));
check("a current one does", consentCovers({ granted_at: "2026-10-19T00:00:00Z", version: "2026-10-18.1", wording_sha: "x" }, MOTIVATION_ANSWERS_SINCE));
check("an answer not restating his line is refused", formAnswerProblems({ ...fa, answer: "I am passionate about search." }, ctx).length > 0);
check("an answer with no recorded line is refused", formAnswerProblems(fa, { ...ctx, recordedLine: null }).length > 0);
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/motivation-answers.test.ts && npx tsx test/apply-consent.test.ts`; `cd server && npx tsx test/apply-consent-drift.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** as listed.
- [ ] **Step 4: Run** the three tests plus `npx tsx test/free-text-answers.test.ts && npx tsx test/answer-rules.test.ts && npx tsx test/salary-band.test.ts && npx tsx test/honesty-memory.test.ts && npx tsx test/seek-form-question.test.ts && npm run typecheck`, and `cd server && npx tsx test/plan-hash-drift.test.ts` (`written_by` is a new field in the hashed plan) — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/land/form-answers.ts pipeline/src/apply/match.ts pipeline/src/apply/types.ts pipeline/src/apply/plan.ts pipeline/src/apply/autopilot.ts pipeline/src/apply/consent.ts server/src/apply-consent.ts pipeline/src/ai-score.ts pipeline/test/motivation-answers.test.ts pipeline/test/apply-consent.test.ts server/test/apply-consent-drift.test.ts` — "On SEEK Quick Apply only, a why-this-role question is answered from his recorded line, through a door, under the new consent".

**Part B deploy checkpoint:** the Part B block of Task 25's deploy steps.

---

## Part C — "Make my application"

### Task 18: The application pack: his folder's files, assembled from what landed

**Files:**
- Create: `pipeline/src/application-pack.ts`
- Modify: `scripts/sync-pi.mjs` (`HOST_LOCAL_DIRS` 202: add `applications`, `employer-facts`, `research-notes`, `form-answers`; only the Pi writes them)
- Test: `pipeline/test/application-pack.test.ts` (create)

**Interfaces:**
- Produces:
  - `export interface PackFile { name: string; kind: "jd" | "notes" | "resume-txt" | "resume-pdf" | "letter-json" | "letter-pdf" | "answers"; bytes: number }`
  - `export interface PackManifest { id: string; company: string; role: string; made_at: string; made_by: string; research_digest: string | null; apply_url: string; files: PackFile[] }`
  - `export function packFileNames(person: string, role: string, company: string): { resume: string; letter: string }` — `Sam-Example-Graduate-Software-Engineer-Acme Data` and `Sam-Example-Cover-Letter-Graduate-Software-Engineer-Acme Data`, as his folders name them (words joined by hyphens, brackets and punctuation dropped, "&" kept as "and").
  - `export function applicationAnswersMarkdown(input: { company: string; role: string; madeOn: string; applyUrl: string; plan: ApplyPlan | null; bank: ApplyAnswerBank; motivationLine: string | null }): string` — copies and headings only. With a readable plan: each question with its value, "yours to answer" for `operator_only` (a motivation question shows his recorded line beside it, labelled as his own words, and is never drafted), and the reason for anything else unanswered. Without one: the answer sheet (the bank's answered entries with their cautions, the standard fields from the Operator Profile) and the link.
  - `export async function assemblePack(profile: Profile, id: string, now?: Date): Promise<PackManifest>` — writes `sync/<slug>/applications/<id>/`: `JD.txt` (the ad body verbatim under a title, company and URL line), `Research notes.md` (`renderResearchNotes`), the resume `.txt` and `.pdf` copied from `resumes/`, the letter `.json` in his shape (merged with his dashboard edits) and `.pdf` copied from `cover-letters/`, `Application answers.md`, and `pack.json` written last and atomically, only when every listed file exists. `pack.json` is what holds the role (Task 20).
  - `export async function readPack(syncRoot: string, id: string): Promise<PackManifest | null>`

- [ ] **Step 1: Write the failing tests** (scratch profile with landed notes, evaluation, resume txt and pdf, letter json and pdf):

```ts
check("his naming", packFileNames("Sam Example", "Software Engineer II (Backend)", "Acme").resume === "Sam-Example-Software-Engineer-II-Backend-Acme");
const m = await assemblePack(profile, "acme", new Date("2026-10-18T03:00:00Z"));
check("seven files", m.files.length === 7);
check("every file sits in the pack directory", m.files.every((f) => !f.name.includes("/") && !f.name.includes("\\") && !f.name.includes("..")));
check("JD.txt is the ad body", (await readFile(join(packDir, "JD.txt"), "utf8")).includes(ad.body));
const md = applicationAnswersMarkdown({ ...input, plan: planWith("Why do you want to work for Acme?", "operator_only") });
check("a motivation question is his to answer", /yours to answer/i.test(md));
check("and shows his recorded line as his own words", md.includes(recordedLine));
// With the letter PDF missing: assemblePack throws and no pack.json exists.
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/application-pack.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** as listed.
- [ ] **Step 4: Run** the test, `npx tsx test/sync-pi-plan.test.ts && npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/application-pack.ts scripts/sync-pi.mjs pipeline/test/application-pack.test.ts` — "An application pack holds his folder's files, assembled from documents that landed through the doors".

### Task 19: `make-application`: one role, end to end, under the model-run lock

**Files:**
- Create: `pipeline/src/make-application.ts` (the server spawns it as `npx tsx src/make-application.ts`, as `run()` in `pipeline-run.ts` 34 does for every script; no npm script is needed)
- Test: `pipeline/test/make-application.test.ts` (create)

**Interfaces:**
- Produces: `npx tsx src/make-application.ts --profile <slug> <id>`, run inside `withModelRunLock("make-application", main)`. Prints `step: <name>` lines (`score`, `research`, `resume`, `letter`, `answers`, `render`, `pack`) for the server's progress, and a final `{"pack": "applications/<id>/pack.json", "files": 7}` line. Exit 3 with `make-application: <reason>` when the role cannot have one: reserved; model score under `tailorThreshold`; no cited blocks.
  1. No evaluation, or an estimate: `runAiScoring(profile, { ids: [id], ... })` first (scoring, outside the ceiling). Re-scoring a model score is never done.
  2. `runAiScoring(profile, { prepare: true, forPerson: true, ids: [id], ... })`: research, resume and letter, no reviewer, no form answer.
  3. A Greenhouse or Lever ad (`locateForm`) gets a plan through `buildPlan` (no browser); a SEEK plan on disk from the last 14 days is used as it is; otherwise the answer sheet.
  4. The resume PDF via `buildResumePdf` and the letter PDF via `render-cover-letter.ts` (pdflatex, present in the app image the server spawns into).
  5. `assemblePack`.

- [ ] **Step 1: Write the failing test** (scratch profile, `stubModel`, `pdflatex` replaced through `PDFLATEX` when the host has none):

```ts
const run = await runMake(["--profile", "t", "acme"]);
check("it ends with the pack line", /"pack": "applications\/acme\/pack.json"/.test(run.output));
check("it reports each step", ["research", "resume", "letter", "pack"].every((s) => run.output.includes(`step: ${s}`)));
check("no review was asked for", !stub.calls.includes("review"));
check("no form answer was written", !existsSync(join(syncRoot, "form-answers", "acme.json")));
const low = await runMake(["--profile", "t", "low-score"]);
check("a role under the threshold says why and exits 3", low.code === 3 && /under the tailoring threshold/.test(low.output));
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/make-application.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** as listed.
- [ ] **Step 4: Run** the test and `npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/make-application.ts pipeline/test/make-application.test.ts` — "make-application turns one role into a pack: research, resume, letter, answers, PDFs".

### Task 20: A pack holds the role for him until "I sent it"

**Files:**
- Create: `pipeline/src/apply/held.ts`, `server/src/held.ts`
- Modify: `pipeline/src/apply/local-gates.ts` (`LocalGateContext.held` filled, outcome `skipped_held_for_person`), `pipeline/src/apply/autopilot.ts` (`runAutopilot` builds `held`; the loop re-reads it per candidate before `buildPlan`; `chooseForDocuments` leaves held roles out), `server/src/handovers.ts` (`listHandovers` 425-613, the Quick Apply exclusion 537-549, `HandoverItem`), `server/src/worker-bundle.ts` (held roles left out), `dashboard/src/types.ts` (`HandoverItem.made_for_you`)
- Test: `pipeline/test/held.test.ts` (create; Review Focus 5), `server/test/handover-pack.test.ts` (create)

**Interfaces:**
- Produces:
  - `export async function heldForPerson(syncRoot: string): Promise<HeldApplication[]>` (pipeline) and `export async function heldForPersonOnServer(syncRoot: string): Promise<HeldApplication[]>` (server) — every `applications/*/pack.json`; an absent directory is none; a pack that will not parse throws, and the autopilot stops rather than reading it as "nothing held".
  - `export async function isHeld(syncRoot: string, id: string): Promise<boolean>` — read immediately before the role's form is read, closing the window between gathering and the loop.
  - The same-employer rule (Task 3) receives `held`, so a pack counts for 14 days from `made_at`.
  - `HandoverItem.made_for_you: boolean`; a role with a pack is listed whatever its board (Quick Apply included), `where` reading "Made for you on <date>: send it yourself", so `markSentByHand` (673) accepts it; the ledger entry it writes is what then stops every later copy.
  - The worker bundle leaves held roles out.

- [ ] **Step 1: Write the failing tests.**

```ts
// held.test.ts: two candidates gathered; pack.json for the first written after gathering, before the loop reaches it
check("a pack written after gathering still stops the send", outcomes.get("rp") === "skipped_held_for_person");
check("a pack counts against the employer for 14 days", localSkip(c({ id: "rp2", company: "Acme Data" }), ctx({ held: [{ id: "rp", company: "Acme Data", made_at: "2026-10-16T00:00:00Z" }] }))?.outcome === "skipped_same_employer");
check("a broken pack stops the run", /could not be read/.test((await runWithBrokenPack()).fatal ?? ""));
// server/test/handover-pack.test.ts: applyability says quick_apply true for "rp", and a pack exists
check("a Quick Apply role with a pack is on the list", view.items.some((i) => i.id === "rp" && i.made_for_you));
check("I sent it accepts it and writes the ledger first", (await markSentByHand(dirs, "rp")).status === "Applied" && ledgerHas("rp"));
check("without a pack it is still the autopilot's", !viewWithoutPack.items.some((i) => i.id === "rp"));
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/held.test.ts`; `cd server && npx tsx test/handover-pack.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** as listed.
- [ ] **Step 4: Run** both, then `cd server && npx tsx test/handovers.test.ts && npx tsx test/handover-sent.test.ts && npx tsx test/handover-order.test.ts && npx tsx test/worker-bundle-copies.test.ts && node test/run-unit.mjs`, `cd pipeline && npx tsx test/local-gates.test.ts && npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/apply/held.ts server/src/held.ts pipeline/src/apply/local-gates.ts pipeline/src/apply/autopilot.ts server/src/handovers.ts server/src/worker-bundle.ts dashboard/src/types.ts pipeline/test/held.test.ts server/test/handover-pack.test.ts` — "A pack holds its role from the autopilot, counts against the employer, and reaches the hand-over list for I sent it".

### Task 21: A pasted link or ad: guarded fetching and a text path in `ingest-url`

**Files:**
- Modify: `pipeline/src/ingest-url.ts` (fetch at 70, the unguarded `main()` call at 154), `pipeline/src/types.ts` (`AdSource` 37 gains `"pasted"`; check every `switch` on `AdSource` still compiles and says something for it)
- Test: `pipeline/test/ingest-url.test.ts` (create)

**Interfaces:**
- Produces:
  - `export interface IngestInput { url?: string; title?: string; company?: string; text?: string }`
  - `export async function ingest(profile: Profile, input: IngestInput, deps?: FetchDeps): Promise<{ id: string; tier: string; existed: boolean }>` — a URL goes through `robotsAllow` and `guardedFetch` (private addresses and redirects into them refused; a disallowed page says to paste the text instead); text needs a title and a company, is at most 64 KB, and writes `source: "pasted"` with `url` the link given, or `pasted:<hash8>` when there is none (the hand-over list shows no link for it). The 200-character body floor stays.
  - CLI `--url <url>` as now, or `--from-file <path to { title, company, text, url? }>`; prints a final `{"id": "..."}` line; `main()` runs only when the file is the entry point (importing it ran a whole ingest until now, the shape CLAUDE.md's "step scripts run on import" note warns about).

- [ ] **Step 1: Write the failing tests.**

```ts
check("a private address is refused", await rejects(ingest(profile, { url: "https://intranet.example/job" }, deps({ "intranet.example": "10.1.2.3" })), /private/));
const pasted = await ingest(profile, { title: "Search Engineer", company: "Xero", text: longAd });
check("pasted text becomes a raw ad", JSON.parse(await readFile(join(rawDir, `${pasted.id}.json`), "utf8")).source === "pasted");
check("a short paste is refused", await rejects(ingest(profile, { title: "x", company: "y", text: "too short" }), /too short/));
check("importing the module runs nothing", importedWithoutSideEffects);
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/ingest-url.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** as listed.
- [ ] **Step 4: Run** the test, `npx tsx test/jobposting.test.ts && npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `pipeline/src/ingest-url.ts pipeline/src/types.ts pipeline/test/ingest-url.test.ts` — "ingest-url fetches through the guard, takes pasted text, and runs nothing on import".

### Task 22: Server routes: the button's state, its run, its files, and an ad from outside the board

**Files:**
- Create: `server/src/application-pack.ts`, `server/src/writing-budget.ts`
- Modify: `server/src/pipeline-run.ts` (beside `letterRunName` 93 and `writeLetterFor` 110; `usesModel` 623), `server/src/index.ts` (beside the letter routes 3342-3501)
- Test: `server/test/application-routes.test.ts` (create), `server/test/run-lock-busy.test.ts`

**Interfaces:**
- Produces:
  - `export function applicationRunName(id: string): string` → `make_application:<id>`; `usesModel` is true for the prefix.
  - `export async function makeApplicationFor(slug: string, id: string): Promise<RunResult>` (spawns `make-application.ts`, id as its own argv entry after `isSafeJobId`, `SEEKER_RUN_ORIGIN: "dashboard"`).
  - `export async function ingestAd(slug: string, input: { url?: string; title?: string; company?: string; text?: string }): Promise<RunResult & { id: string | null }>` — a URL only when `http(s)`, at most 2048 characters, no whitespace; text through a temporary file as `runWithBatch` (786) does, removed afterwards.
  - `server/src/writing-budget.ts`: `export async function writingBudgetToday(syncRoot: string, now?: Date): Promise<{ spent_usd: number; ceiling_usd: number }>` with the server's prices and the pipeline's step rules (drift-tested against `CEILING_STEPS` and `UNPRICED_CALL_USD` in `server/test/prices-drift.test.ts`).
  - `server/src/application-pack.ts`: `export function applicationBlocker(job: DashboardJob, routeKind: string, budget: { spent_usd: number; ceiling_usd: number }): { code: string; detail: string } | null` — no provider key; reserved; scored by a model under `tailorThreshold` ("Seeker writes a tailored resume for roles scoring 60 or more; this one scored N"); no cited evidence; the budget spent. An estimate is not a blocker: the run scores it first. `export function packFileAllowed(manifest: PackManifest, name: string): boolean` (exact match to a listed name, no separators). `export async function readPackOnServer(dirs: ProfileDirs, id: string): Promise<PackManifest | null>`. `export async function sameEmployer(dirs: ProfileDirs, company: string, now: Date): Promise<Array<{ what: string; when: string }>>` (ledger and packs, 14 days) — shown as a note, never a blocker: the button is his choice.
  - Routes, all behind `resolveDirs`:
    - `GET /api/jobs/:id/application` → `{ eligible, blocker, running, step, finished_at, ok, reason, pack, budget, same_employer }` (`step` is the last `step:` line of the run's output).
    - `POST /api/jobs/:id/application` → 202, or 409 `already_running`, 409 `pack_exists` (unless the body says `{ "again": true }`), 409 `model_busy`, 503 with `Retry-After` when the model-run lock is held, 422 with the blocker.
    - `GET /api/jobs/:id/application/files/:name` → the file with `Content-Disposition: attachment`; 404 unless `packFileAllowed`.
    - `POST /api/applications/from-ad` (body under 64 KB) → makes the same 409 `model_busy` and 503 lock checks as the POST above before it ingests anything, then ingests (awaited, seconds), starts the run for the new id and answers 202 `{ id, state }`; 422 with the ingest's own message.
    - `GET /api/applications` → the profile's pack manifests, newest first (for the workstation pull).

- [ ] **Step 1: Write the failing tests.**

```ts
check("a 45 is blocked with the threshold named", applicationBlocker(job({ fitness_score: 45, scored_by: "api-key:gpt-4.1" }), "api-key", budget)?.code === "below_threshold");
check("an estimate is not blocked", applicationBlocker(job({ fitness_score: 70, scored_by: "deterministic-lexical" }), "api-key", budget) === null);
check("a spent budget blocks", applicationBlocker(job({}), "api-key", { spent_usd: 5, ceiling_usd: 5 })?.code === "budget_spent");
check("the router route blocks", applicationBlocker(job({}), "local-router", budget)?.code === "no_provider_key");
check("a listed file is allowed", packFileAllowed(manifest, "JD.txt"));
check("a traversal is not", !packFileAllowed(manifest, "../jobs/acme.json"));
check("a name not listed is not", !packFileAllowed(manifest, "USER.md"));
check("the run name spends the model", usesModel(applicationRunName("acme")));
```

- [ ] **Step 2: Run.** `cd server && npx tsx test/application-routes.test.ts && npx tsx test/run-lock-busy.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** as listed.
- [ ] **Step 4: Run** both, `npx tsx test/prices-drift.test.ts && npx tsx test/job-id-boundary.test.ts && node test/run-unit.mjs && npx tsc --noEmit -p tsconfig.json` — expected PASS.
- [ ] **Step 5: Commit** `server/src/application-pack.ts server/src/writing-budget.ts server/src/pipeline-run.ts server/src/index.ts server/test/application-routes.test.ts server/test/run-lock-busy.test.ts server/test/prices-drift.test.ts` — "Routes for Make my application: its state, its run, its files, and an ad from outside the board".

### Task 23: The role page's button and the paste-an-ad form

**Files:**
- Create: `dashboard/src/components/MakeApplicationPanel.tsx`, `dashboard/src/components/PasteAdForm.tsx`, `dashboard/src/application-state.ts`
- Modify: `dashboard/src/components/JobDetail.tsx` (above the documents section at 757), `dashboard/src/components/CoverLetterPanel.tsx` (`WriteLetter` 125-214), `dashboard/src/components/LaunchpadView.tsx`, `dashboard/src/api.ts` (beside `fetchLetterWriteState` 1147), `dashboard/src/types.ts`
- Test: `dashboard/test/application-state.test.ts` (create), `dashboard/test/design-lint.test.ts`

**Interfaces:**
- Produces:
  - `api.ts`: `fetchApplicationState(profile: string, id: string): Promise<ApplicationState>`, `makeApplication(profile: string, id: string, again?: boolean): Promise<ApplicationState>`, `makeApplicationFromAd(profile: string, input: PastedAd): Promise<{ id: string; state: ApplicationState }>`, `applicationFileUrl(profile: string, id: string, name: string): string`.
  - `types.ts`: `ApplicationState`, `PackView`, `PastedAd`.
  - `application-state.ts`: `export const APPLICATION_STEPS = ["score", "research", "resume", "letter", "answers", "render", "pack"] as const`; `export function stepProgress(step: string | null): { index: number; total: number; label: string }`; `export function stateMessage(state: ApplicationState): string` (plain words, never a raw error: the blocker's detail, "Researching Acme Data…", "Ready. Check it, send it, then press I sent it.").
  - `MakeApplicationPanel` follows `WriteLetter` (`CoverLetterPanel.tsx` 125-214): loads the state, polls every 4 s while running and stops when finished, one button disabled while starting ("Make my application"; "Make it again" when a pack exists), a step list with the current step announced in a live region, then the files as download links, the apply link, the budget line, any same-employer note, and "I sent it" (the existing hand-over endpoint, with its own confirm wording).
  - `PasteAdForm` on the launchpad: a link, or a title, company and the ad's text; visible labels; errors in plain words beside the field; on success it opens the new role's page.
  - `WriteLetter`'s "Write the cover letter" button is not drawn where the role can have a pack: after Task 16 a letter written there has no research and the autopilot will never send it, so it says "Make my application writes this role's letter with its research" and points at the panel above instead. The letter editor is unchanged.

- [ ] **Step 1: Write the failing test.**

```ts
expect(stepProgress("letter")).toEqual({ index: 3, total: 7, label: "Writing the letter" });
expect(stepProgress(null).index).toBe(0);
expect(stateMessage({ ...base, blocker: { code: "below_threshold", detail: "Seeker writes a tailored resume for roles scoring 60 or more; this one scored 45." } })).toMatch(/scored 45/);
expect(stateMessage({ ...base, ok: false, reason: "TypeError: x is undefined" })).not.toMatch(/TypeError|undefined/);
```

- [ ] **Step 2: Run.** `cd dashboard && npx vitest run test/application-state.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** to DESIGN.md (the existing kit in `dashboard/src/ui/`, no new colours, `Spinner`, `Button`, `Why`).
- [ ] **Step 4: Run** `npx vitest run test/application-state.test.ts test/design-lint.test.ts && npm run typecheck` — expected PASS. Open a role page through the local preview and check it in both colour schemes.
- [ ] **Step 5: Commit** `dashboard/src/components/MakeApplicationPanel.tsx dashboard/src/components/PasteAdForm.tsx dashboard/src/application-state.ts dashboard/src/components/JobDetail.tsx dashboard/src/components/CoverLetterPanel.tsx dashboard/src/components/LaunchpadView.tsx dashboard/src/api.ts dashboard/src/types.ts dashboard/test/application-state.test.ts` — "Make my application on a role's page, and an ad from outside the board on the launchpad".

### Task 24: Into the vault: the workstation pulls each pack into `Applications/<Company>/`

The Pi cannot write to the vault, so the workstation reads the packs over HTTP with his personal access token (no ssh, which now needs a Tailscale browser approval and otherwise exits 0 having done nothing).

**Files:**
- Create: `scripts/pull-applications-plan.mjs`, `scripts/pull-applications.mjs`
- Modify: root `package.json` (`"pull-applications": "node scripts/pull-applications.mjs"`)
- Test: `pipeline/test/pull-applications.test.ts` (create; imports the plan module as `sync-pi-plan.test.ts` does)

**Interfaces:**
- Produces (`pull-applications-plan.mjs`, pure):
  - `export function folderFor(existing: string[], company: string): string` — an existing folder whose name normalises to the same `companyKey`, else the company as written with `<>:"/\|?*` removed.
  - `export function writesFor(files: Array<{ name: string; sha256: string }>, onDisk: Map<string, string>, day: string): Array<{ name: string; as: string }>` — a new file is written as itself; the same content is skipped; a file of that name with other content is never overwritten: the new one is written as `<base> (Seeker <day>).<ext>`.
  - `export function pending(manifests: Array<{ id: string; made_at: string }>, pulled: Record<string, string>): string[]`
- `pull-applications.mjs`: `SEEKER_URL` (default `http://seeker-host:8082`), `SEEKER_TOKEN` (required; says where to make one), `SEEKER_PROFILE` (default `danny`), `VAULT_APPLICATIONS` (default `<your-vault>\Applications`); records pulls in `Applications/.seeker-pulled.json`; prints what it wrote and what it kept; deletes nothing.

- [ ] **Step 1: Write the failing test.**

```ts
check("an existing folder is reused", folderFor(["Acme Data", "Xero"], "Acme Data Pty Ltd") === "Acme Data");
check("a new folder takes the company as written", folderFor([], "Acme Solutions") === "Acme Solutions");
check("Windows-illegal characters go", folderFor([], "A/B: Co?") === "AB Co");
const w = writesFor([{ name: "JD.txt", sha256: "a" }, { name: "Research notes.md", sha256: "b" }], new Map([["JD.txt", "a"], ["Research notes.md", "c"]]), "2026-10-18");
check("the same file is skipped", !w.some((x) => x.name === "JD.txt"));
check("his edited notes are kept and the new copy sits beside them", w.some((x) => x.as === "Research notes (Seeker 2026-10-18).md"));
check("a pulled pack is not pending", pending([{ id: "rp", made_at: "t1" }], { rp: "t1" }).length === 0);
check("a remade pack is", pending([{ id: "rp", made_at: "t2" }], { rp: "t1" }).length === 1);
```

- [ ] **Step 2: Run.** `cd pipeline && npx tsx test/pull-applications.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** both scripts.
- [ ] **Step 4: Run** the test and `npx tsx test/root-scripts.test.ts` — expected PASS.
- [ ] **Step 5: Commit** `scripts/pull-applications-plan.mjs scripts/pull-applications.mjs package.json pipeline/test/pull-applications.test.ts` — "The workstation pulls each application pack into the vault, and never overwrites his edits".

---

### Task 25: CLAUDE.md records the rules and Danny's decisions of 18 October, and the deploy

**Files:**
- Modify: `CLAUDE.md`

- [ ] **Step 1: Write the sections.**
  - Pipeline Ownership table: rows for 3c "Research the employer and the role" (`research/employer-facts.ts`, `research/role-notes.ts`, inside `ai-score --prepare`) → `sync/<slug>/employer-facts/<key>.json`, `research-notes/<id>.json`; 3d "Prepare the chosen roles" (`ai-score --prepare`) → evaluations, resumes, letters, `form-answers/<id>.json`; 3e "Make my application" (`make-application.ts`) → `applications/<id>/`; and "Pull packs into the vault" (`scripts/pull-applications.mjs`, workstation) → the vault.
  - New section "## Smarter applications (18 October 2026)":
    - The gates (Tasks 1-3) and Danny's values: `client` dropped from `onlyFamilies` (reverses 16 October's addition), accountant and insolvency skipped, early-career floor and `tailorThreshold` 60, one application per employer per 14 days counting packs, hourly or casual held outside the chosen families, cap 8.
    - Documents are written just in time: the autopilot's local gates choose, `--prepare` writes for those only, the autopilot sends only documents carrying the current research digest, old-style documents are never sent, and the score-time resume (gpt-4.1, labelled `score`) is accepted spend that is never sent.
    - The $5 ceiling: research and write lines only, by Sydney day, unpriced api-key calls at $0.50, a stop; the button and the autopilot share it; the reviewer is outside it and reads only just-in-time documents.
    - Research: the provider searches, Seeker verifies each quote on the page through the guarded fetch, unverified facts are dropped by name, nothing in research is a fact about the person; employer facts kept 30 days, notes per role.
    - Employer figures: the letter door now checks numbers itself (it did not, though this file said so); a figure outside USER.md passes only from a verified fact, in a sentence naming the employer with no first person; validate reads the facts stored on the letter.
    - The letter and resume standards (Tasks 10-11), with page one taken from his examples, not from `role-families.ts`, which still names nobody.
    - Exemplars and motivation lines are his: staged and checked here, installed on the Pi by him.
    - "Make my application": eligible roles (model-scored, 60 or more, or an estimate it scores first), what the pack holds, that it holds the role from the autopilot until "I sent it", that it never drafts a motivation answer, and that a pasted link is fetched through the guard.
  - Step 7 "Some questions are never answered at all": add the one exception by Danny's decision of 18 October ("only for quick apply stuff"): the autopilot answers a why-this-role question on a SEEK Quick Apply form from his recorded motivation line through `land/form-answers.ts`, with `written_by`, only under consent `2026-10-18.1`; every other category stays held back, and the button never drafts one.
  - "The apply step runs four more times a day": `--letters-only` and the employer research step are gone from the cycle; `--prepare` replaces the review step.
  - "A model reads every document before the autopilot sends it": it now reads only just-in-time documents.
  - Persistence: `employer-facts/`, `research-notes/`, `form-answers/` and `applications/` are pipeline artefacts written only on the Pi, held back by `sync-pi.mjs`.
- [ ] **Step 2: Check.** `cd pipeline && node test/run-unit.mjs && npm run typecheck`; `cd server && node test/run-unit.mjs`; `cd dashboard && npx vitest run && npm run typecheck`.
- [ ] **Step 3: Commit** `CLAUDE.md` — "CLAUDE.md: smarter applications, and Danny's decisions of 18 October".
- [ ] **Step 4: Deploy** (each block after its part; never restart under a live autopilot: on 26 September a cycle was killed mid-run).

  **Before every restart:** `ssh pi@seeker-host.local 'docker ps --format "{{.Names}} {{.Command}}" | grep -E "pipeline|nightly" ; ls ~/seeker-data/sync/danny/.autopilot.lock ~/seeker-data/sync/danny/.model-run.lock 2>/dev/null'`. If either lock or a cycle container is present, wait for the cycle to end, then restart.

  **Part A**
  1. `SEEKER_PI_HOST=pi@seeker-host.local node scripts/deploy-pi.mjs --apply --build`, then after the cycle check `SEEKER_PI_HOST=pi@seeker-host.local node scripts/deploy-pi.mjs --apply --build --restart`.
  2. Read the live policy with `seeker_apply_limits` (MCP) or `GET /api/settings/policy?profile=danny`; do not take values from the repo's template. Then set with `seeker_set_apply_limits` or `PUT /api/settings/policy`: `minScore: 60`, `dailyCap: 8`, `perBoardDailyCap: { "seek": 8 }`, `onlyFamilies` = the current list without `client` (target `["insurance", "finance", "data", "software"]`), `skipOtherDisciplines: true` (confirm it is already on), `employerCooldownDays: 14` (confirm the default shows). Quote `effectiveDailyCap` back (8).
  3. `tailorThreshold`: `config/seeker.json` is per host, excluded by deploy-pi, and the settings page does not edit it. On the Pi: `cp ~/seeker/config/seeker.json ~/seeker/config/seeker.json.before-2026-10-18`, set `"tailorThreshold": 60`, restart the app after the cycle check, and confirm `GET /api/config` says 60. `validate` only warns about a missing resume above the threshold, so the existing 25-59 resumes stop nothing.
  4. Next morning: the autopilot report's `dropped_before_considering` shows `other_field`, `pay_basis` and `below_score` moving, and no outcome is `skipped_same_employer` for an employer sent to more than 14 days ago.

  **Part B**
  1. Confirm the Pi's `.env` sets `SEEKER_WRITER_MODEL=gpt-5.5` and `SEEKER_OPENAI_MODEL=gpt-4.1`; deploy and restart as above.
  2. Danny installs the exemplars: copy the staged folder to the Pi, run `docker compose run --rm -T pipeline npx tsx src/stage-exemplars.ts --check <dir> --profile danny`, then `mv profiles/danny/exemplars profiles/danny/exemplars.before-2026-10-18 && mv <dir> profiles/danny/exemplars`. Never `--push-profiles`: it would replace the Pi's USER.md with the workstation's.
  3. Danny reads the motivation lines in `_Templates/motivation-lines-2026-10-18.md`; at his direction, back up `profiles/danny/USER.md` as `USER.md.before-2026-10-18-motivation`, add the lines inside `## Operator Profile`, run `npm run readiness -- --profile danny` and `npx tsx src/motivation-draft.ts --installed --profile danny` in the pipeline container, and list the installed lines back to him.
  4. Danny agrees again on the Settings page (the wording changed to version `2026-10-18.1`). Until he does, motivation questions stay held back, by design. The panel already offers "agree" while a held consent is not current (`SettingsView.tsx` 1417-1422 sends `{ consent: "grant" }`), and a grant writes a fresh record without touching `enabled`, so applying stays on and no phrase is retyped. Confirm afterwards that `GET /api/settings/policy` shows `consent.version` `2026-10-18.1` and `applying: true`.
  5. `docker compose run --rm -T pipeline npm run score:ai -- --profile danny --prepare --dry-run` shows the chosen ids and the budget; the first live cycle's log shows `--prepare`, `research` and `write` lines in `ai-usage.jsonl`, and spend that day under $5.

  **Part C**
  1. Deploy and restart as above. On the role page of a role at 60 or more, press "Make my application" once and check the seven files.
  2. On the workstation: make a personal access token on the Account page, put `SEEKER_TOKEN` in the workstation's `.env`, run `npm run pull-applications`, and check the folder. To pull every 15 minutes, Danny may register it: `schtasks /Create /SC MINUTE /MO 15 /TN "Seeker pull applications" /TR "cmd /c cd /d \"<path-to-seeker>\" && npm run pull-applications"` (his choice; nothing registers it for him).
  3. `docs/external-jd-workflow.md` is another session's uncommitted file: tell Danny the button now does its steps 1-7 and leave the edit to its owner.
