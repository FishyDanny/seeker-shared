# Mail labels (step 9d) implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every 15 minutes the Pi gives new job-mailbox mail one of seven
coloured Gmail labels. Interviews, tests, offers and recruiter messages also get
a star. Step 9 then picks up urgent mail within minutes.

**Architecture:**
- `mail-label.ts` reads the Inbox through Himalaya. It decides by fixed rules
  where it can, and otherwise by the classifier `email-scan.ts` already uses,
  which moves into a shared module. It applies a label with an IMAP COPY into
  the label's folder and a star with the `flagged` flag.
- Each decision goes into `sync/<slug>/mail-labels.json`. That record stops a
  message being touched twice, and step 9 reuses it so a message is classified
  once.

**Tech stack:**
- TypeScript run with tsx, using the repo's own `check()` test harness.
- Himalaya v2.0.0 CLI.
- A user-scope systemd timer on the Pi.

**Spec:** `docs/plans/2026-10-17-mail-labels-design.md`

## Global constraints

- **Mailbox writes.** Only two, and nothing else:
  - `message copy --from Inbox --to <one of the seven labels> <uid>`;
  - `flag add --flag flagged <uid>`.
- **Labels, exactly:** `1: Job Alerts`, `2: OA`, `3: Interviews`,
  `4: Rejections`, `5: Offers`, `6: Applied`, `7: Recruiters`.
- **Stars:** `2: OA`, `3: Interviews`, `5: Offers` and `7: Recruiters` only.
- **Quotes.** A label chosen by the model needs a quote that passes
  `quoteIsVerbatim`.
- **Limits:**
  - at most 60 model calls per run by default;
  - 3 attempts per message;
  - listing window 2 days, with `--since` to override;
  - prune record entries older than 130 days.
- **Lock.** `sync/<slug>/.mail-label.lock`. A held lock exits 4 at once.
- **Step 9's own lock.** `sync/<slug>/.email-scan.lock`, the same behaviour.
- **The record.** If `mail-labels.json` exists and will not parse, stop. Only
  ENOENT reads as empty.
- **Who runs.** Only profiles that `mailAccountFor` names and an account owns.
- **Code conventions.** No explicit `any`. Australian spelling for names we
  choose. No emojis in comments. Comments explain why.

## Review focus

1. **Gmail answers 0 envelopes or Himalaya errors part-way.** The run records
   `last_error`, exits 1, and marks nothing done.
   - Test: `labelMailbox` with a client whose `addLabel` throws.
2. **A label folder is missing.** Only that label is skipped and the run names
   it. The message stays `pending` so a later run applies it.
   - Test: in task 3.
3. **The same subject with a different Message-ID** (repeated SEEK alerts) is
   each its own entry. A message with no Message-ID falls back to `uid|subject`.
   - Test: in task 2.
4. **The model returns a kind outside the set, or no JSON.** That counts as
   unclassified: no label, `attempts` goes up.
   - Test: in task 1 for parsing, task 3 for attempts.
5. **A personal or employer email whose subject contains "new job".** It must
   reach the model, not be filed as a Job Alert.
   - Test: in task 2.

---

### Task 1: Shared mail rules and classifier

**Files:**
- Create `pipeline/src/mail-rules.ts`, holding these, moved verbatim from
  `email-scan.ts`:
  - `Envelope`, `NOISE_SENDERS`, `SEEK_CONFIRMATION_SUBJECTS`,
    `SEEK_UNINFORMATIVE_SUBJECTS`, `NOISE_SUBJECTS`;
  - `isSeekConfirmation`, `isNoise`.
- Create `pipeline/src/mail-classify.ts`, holding `classify` moved from
  `email-scan.ts`, with a `purpose` parameter.
- Modify `pipeline/src/email-scan.ts` to import both, and to re-export
  `Envelope`.
- Test: `pipeline/test/mail-classify.test.ts`.

**Interfaces:**
- Produces:
  - `export type LabelKind = SignalKind | "recruiter" | "unrelated"`
  - `export const SCAN_KINDS: SignalKind[]` and
    `export const LABEL_KINDS: LabelKind[]`
  - `export function systemPrompt(purpose: "scan" | "label"): string`
  - `export function parseClassification(content: string, purpose: "scan" | "label", classifiedBy: string): Classification | null`
  - `export async function classify(apiKey: string, subject: string, from: string, body: string, purpose?: "scan" | "label"): Promise<Classification | null>`,
    with `purpose` defaulting to `"scan"`
  - `export const CLASSIFIER_MODEL`

- [ ] **Step 1. Write the tests.**
  - `systemPrompt("scan")` equals the string `email-scan.ts` sends today.
    Copy it into the test as a literal.
  - `systemPrompt("label")` contains `recruiter` and `unrelated`.
  - `parseClassification('{"kind":"recruiter","quote":"x"}', "scan", "m")` is
    `null`.
  - The same input with `"label"` gives `kind: "recruiter"`.
  - `parseClassification("not json", "label", "m")` is `null`.
- [ ] **Step 2. Run them.** `cd pipeline && npx tsx test/mail-classify.test.ts`
  should FAIL: the module does not exist yet.
- [ ] **Step 3. Implement.** Move the code. The label prompt is step 9's prompt
  with the question widened to "an email in a job seeker's mailbox" and these
  definitions added:
  - `recruiter`: a recruiter, agency or hiring person reaching out first, not a
    reply to an application;
  - `unrelated`: newsletters, job-alert digests, social notifications, receipts,
    account or security notices, personal mail;
  - "when unsure between interview, assessment or offer and anything else,
    choose interview, assessment or offer".
- [ ] **Step 4. Run the new test plus the existing email tests.**
  `npx tsx test/mail-classify.test.ts && npx tsx test/email-employer-match.test.ts && npx tsx test/email-domain-match.test.ts && npx tsx test/hand-sent.test.ts && npm run typecheck`
  should PASS.
- [ ] **Step 5. Commit:** "Step 9's classifier moves to mail-classify.ts and learns two answers for labelling".

### Task 2: Labels, rules and the record

**Files:**
- Create: `pipeline/src/mail-labels.ts`
- Test: `pipeline/test/mail-labels.test.ts`

**Interfaces:**
- Consumes: `Envelope`, `isNoise` and the lists from `mail-rules.ts`;
  `LabelKind`.
- Produces:
  - `export const LABELS` (the seven names, as const) and
    `export type LabelName`
  - `export function labelFor(kind: LabelKind): { label: LabelName | null; star: boolean }`
  - `export interface ListedEnvelope extends Envelope { messageId: string | null }`
  - `export type RuleDecision = { rule: "job-alert" | "seek-submitted" | "seek-notice" | "notification" | "newsletter" | "own-mail"; label: LabelName | null } | { rule: "read-seek" } | null`
  - `export function ruleDecision(env: ListedEnvelope): RuleDecision`. `null`
    means "ask the model"; `read-seek` means "read the body for `seekTemplate`
    first".
  - `export function entryKey(env: ListedEnvelope): string`
  - `export interface MailLabelEntry`, `export interface MailLabelsFile`, and
    `RunCounts`, as in the spec
  - `export async function readLabelRecord(path: string, slug: string): Promise<MailLabelsFile>`,
    which throws on anything except ENOENT
  - `export async function writeLabelRecord(path: string, file: MailLabelsFile): Promise<void>`,
    which prunes and then writes atomically
  - `export function pruneEntries(file: MailLabelsFile, now: Date): MailLabelsFile`,
    keeping 130 days
  - `export function readArgs(...)` and `export function writeArgs(...)`, the only
    builders of Himalaya arguments:
    - `writeArgs({ op: "label", uid, label })` gives
      `["message","copy","--from","Inbox","--to",label,uid]`;
    - `writeArgs({ op: "star", uid })` gives
      `["flag","add","--flag","flagged",uid]`;
    - both throw on a label outside `LABELS` or a uid that is not digits.
  - `export function reusableFor(file: MailLabelsFile, messageId: string | null, uid: string, subject: string, body: string): { kind: SignalKind; quote: string; classified_by: string } | null`

- [ ] **Step 1. Write the tests.** Real subjects from the 13–17 October sample:
  - **Job alerts.** Each of these gives `job-alert` and `1: Job Alerts`:
    - `Jora Job Alert <donotreply@jora.com>` "NEXTGEN is hiring for Developer + 12 other similar jobs in Sydney"
    - Glassdoor "DevOps Engineer at Corto and 8 more jobs in Sydney for you"
    - `LinkedIn <jobs-noreply@linkedin.com>`
    - `Blackbird via Getro <hello@getro.com>` "New jobs for you in Blackbird's job board"
    - `SEEK Grad <mail@gradconnection.com>` "Top jobs from EY and more"
  - **Applied.** SEEK "Your application was successfully submitted" gives
    `seek-submitted` and `6: Applied`.
  - **No label, no model.** These give `seek-notice` with no label:
    - SEEK "123456 is your code for SEEK"
    - "Acme Accounting has viewed your application"
    - "Windcave Limited and 5 others are still accepting applications"
  - **Read the body first.** SEEK "Application update for Junior Data Analyst at
    Acme Research" gives `read-seek`.
  - **Ask the model.** Each of these gives `null`:
    - `Chris Recruiter <chris@acmesolutions.com.au>` "Acme Solutions - Phone Screen Setup"
    - `Acme Talent via SEEK <noreply@seek.com.au>` "Sam, Acme Talent has approached you with a job opportunity"
    - `HR <hr@acme.com.au>` "Your new job offer" (review focus 5)
  - **Our own mail.** `Seeker <noreply@example.com>` gives `own-mail`.
  - **Notifications.** `Pat Example on LinkedIn <notifications-noreply@linkedin.com>`
    gives `notification`.
  - **Newsletters.** `Mobbin <newsletter@mobbin.com>` gives `newsletter`.
  - **`labelFor`.** `labelFor("interview")` gives `3: Interviews`, starred.
    `labelFor("rejection")` is not starred. `labelFor("other")` and
    `labelFor("unrelated")` have no label.
  - **`writeArgs`.** The exact arrays above. It throws for `"Inbox"`,
    `"[Gmail]/Trash"` and uid `"1; rm"`.
  - **`readArgs`.** It only produces `envelope search`, `message read` or
    `mailbox list` arguments.
  - **`entryKey`.** It uses the Message-ID when present. Two envelopes with the
    same subject and different Message-IDs get different keys.
  - **`readLabelRecord`.** On a missing file it gives an empty record. On
    `"{not json"` it throws.
  - **`pruneEntries`.** It drops an entry 131 days old and keeps one 129 days
    old.
  - **`reusableFor`.**
    - It gives back the stored kind when the quote is in the body.
    - It gives `null` when the subject differs, when the kind is `recruiter`,
      or when the quote is missing from the body.
- [ ] **Step 2. Run.** `npx tsx test/mail-labels.test.ts` should FAIL.
- [ ] **Step 3. Implement.**
  - Job-alert senders are `indeed`, `jora job alert`, `linkedin job`,
    `jobs-listings@linkedin`, `jobs-noreply@linkedin`, `jobalerts-noreply@linkedin`,
    `glassdoor`, `adzuna`, `getro.com`, `gradconnection.com`, `jobalert` and
    `builtin.com`.
  - `NOISE_SUBJECTS` count as an alert only from an automated address
    (`no-?reply|donotreply|notifications?|alerts?|jobs?@|hello@|mail@`).
  - Any subject matching
    `/\b(interview|offer|assessment|shortlist|phone screen|screening|invitation|next steps?|congratulations)\b/i`
    never counts as an alert or a notification.
  - The SEEK uninformative subjects become `seek-notice`. Other SEEK mail
    becomes `read-seek`.
- [ ] **Step 4. Run.** `npx tsx test/mail-labels.test.ts && npm run typecheck`
  should PASS.
- [ ] **Step 5. Commit:** "mail-labels.ts: the seven labels, the rules that need no model, and the record".

### Task 3: The labeller run and its CLI

**Files:**
- Create: `pipeline/src/mail-label.ts`
- Modify: `pipeline/package.json`, adding `"mail-label": "tsx src/mail-label.ts"`
  in this hunk only. The working tree carries another session's
  `render-external` line, which is not ours to commit.
- Test: `pipeline/test/mail-label.test.ts`

**Interfaces:**
- Consumes: everything Task 2 produces; `classify` from Task 1; `seekTemplate`,
  `messageText` and `quoteIsVerbatim`.
- Produces:
  - `export interface MailClient { list(since: string, limit: number): Promise<ListedEnvelope[]>; read(uid: string): Promise<string>; mailboxes(): Promise<string[]>; addLabel(uid: string, label: LabelName): Promise<void>; star(uid: string): Promise<void> }`
  - `export type Classifier = (subject: string, from: string, body: string) => Promise<Classification | null>`
  - `export async function labelMailbox(record: MailLabelsFile, client: MailClient, classifier: Classifier | null, options: { since: string; maxCalls: number; dryRun: boolean; now: Date }): Promise<{ record: MailLabelsFile; counts: RunCounts; urgent: number }>`
  - CLI flags: `--profile`, `--since YYYY-MM-DD`, `--max-calls N`,
    `--dry-run`, `--then-scan`.
  - Exit codes: 0 when the run finished; 1 on a mailbox or record failure;
    4 when the lock is held.

- [ ] **Step 1. Write the tests,** with a fake `MailClient` recording calls and a
  fake classifier.
  - **An alert.** One `addLabel(uid, "1: Job Alerts")`, no star, no classifier
    call.
  - **An interview** with a verbatim quote: `addLabel` with `3: Interviews`,
    then `star`, and `urgent === 1`.
  - **A bad quote** (not in the body): no `addLabel`, the entry is `pending`
    with `attempts: 1`. After a third such run it is `gave-up`. A fourth run
    does not call the classifier.
  - **Already recorded** `done`: no client write and no classifier call.
  - **`dryRun`:** no `addLabel` or `star` calls, and the record is unchanged.
  - **`maxCalls: 1`** with three model-bound messages: one classifier call. The
    others are untouched and not recorded.
  - **`mailboxes()` lacks `5: Offers`** and the message is an offer: no
    `addLabel`, the entry stays `pending`, and `counts.missing_labels` includes
    `5: Offers`.
  - **`addLabel` throws:** the entry is not `done`, and the error is re-thrown
    after the record is saved.
  - **A `read-seek` message** whose raw body is SEEK's "unlikely to progress
    further" notice: `4: Rejections`, `classified_by: "seek-template"`, no
    classifier call.
  - **`classifier === null`:** rule labels are applied, model-bound messages are
    left untouched, and `counts.no_model` equals their number.
- [ ] **Step 2. Run.** `npx tsx test/mail-label.test.ts` should FAIL.
- [ ] **Step 3. Implement `labelMailbox`.**
  - Read the bodies it needs with six workers.
  - Process oldest first.
  - Count every outcome, including zeros.
- [ ] **Step 3b. Implement `main()`.**
  - Resolve the mailbox with `mailAccountFor`. A miss is skipped with exit 0.
    Check ownership through `ownedSlugs(join(ROOT, "config", "users.json"))`.
  - Take the lock.
  - Read the record. Build the real `MailClient` from `readArgs` and `writeArgs`
    with `execFile`.
  - Choose the classifier:
    - `null` when `CONFIG.modelAccess === "claude-code"`;
    - `null` when there is no key and no `modelRoute`;
    - otherwise `classify(..., "label")`.
  - Set `setUsageContext({ profile, step: "mail-label" })`.
  - Write the record with `last_run_at`, `last_error` and `last_counts`.
  - With `--then-scan`, when `urgent > 0` or `scan_owed_since` is set, spawn
    `npm run --silent email-scan -- --profile <slug>` and then `prep-docs`.
    Clear `scan_owed_since` on exit 0. On exit 4 or any failure, keep it set.
  - Print one count line.
- [ ] **Step 4. Run.** `npx tsx test/mail-label.test.ts && npm run typecheck`
  should PASS.
- [ ] **Step 5. Commit:** "Step 9d: mail-label.ts labels and stars the job mailbox".

### Task 4: Step 9 reuses the record, holds its own lock, and keeps the Message-ID

**Files:**
- Modify: `pipeline/src/email-scan.ts`
  - `listEnvelopes` keeps `message-id` from its JSON listing;
  - `main` takes `.email-scan.lock`;
  - the classify loop checks `reusableFor` first.
- Test: add cases to `pipeline/test/mail-labels.test.ts`. Reuse is a pure
  function, so its cases live there.

- [ ] **Step 1. Implement the lock.** Use `acquireLock(join(syncRoot, ".email-scan.lock"), { staleAfterMs: 30*60_000, holder: "email-scan pid <pid>" })`.
  On `LockHeldError`, print the holder and exit 4. Release it in `finally`.
- [ ] **Step 2. Implement reuse.**
  - Load the record with `readLabelRecord`. If that fails, warn and classify as
    before: reuse only saves money.
  - For each candidate, `reusableFor(...) ?? await classify(...)`.
  - A reused result records `classified_by: "<model> (mail-label)"`.
  - Count reuses on the summary line.
- [ ] **Step 3. Run.** `npm run typecheck && npx tsx test/mail-labels.test.ts && npx tsx test/email-employer-match.test.ts`
  should PASS.
- [ ] **Step 4. Commit:** "Step 9 reuses the labeller's answer and takes its own lock".

### Task 5: The Pi runs it every 15 minutes

**Files:**
- Create:
  - `scripts/pi-mail-label.sh`, following `pi-nightly-all.sh`'s profile rules:
    USER.md, `profiles:owned`, the count printed, and zero failing;
  - `deploy/seeker-mail-label.service`, user scope,
    `ExecStart=/usr/bin/docker compose run --rm -T pipeline sh /app/scripts/pi-mail-label.sh`,
    `TimeoutStartSec=12m`;
  - `deploy/seeker-mail-label.timer`, with `OnCalendar=*:0/15` and
    `Persistent=false`.
- Modify:
  - `deploy/install-timers.sh`: add `seeker-mail-label` to `UNITS`;
  - `scripts/sync-pi.mjs`: add `mail-labels.json` to `HOST_LOCAL_FILES`.
- Test: the existing `pipeline/test/deploy-units.test.ts` covers the new
  service.

- [ ] **Step 1. Write the files.** The script runs
  `npm run --silent mail-label -- --profile "$slug" --then-scan` for each
  profile. A profile's non-zero exit is logged and does not stop the others.
  The script must have LF line endings; check with `file`.
- [ ] **Step 2. Run.** `cd pipeline && npx tsx test/deploy-units.test.ts`
  should PASS.
- [ ] **Step 3. Commit:** "The Pi labels mail every 15 minutes".

### Task 6: To do says when mail was last labelled

**Files:**
- Modify:
  - `server/src/todo.ts`: add `labeller: { state: "never" | "ran" | "unreadable"; last_run_at: string | null; last_error: string | null }`
    to `TodoView`, read from `mail-labels.json` beside the signals;
  - `dashboard/src/types.ts`: the same field;
  - `dashboard/src/components/TodoView.tsx`: after "Mailbox last read …" add
    " Mail last labelled {age}." or " The mail labeller's last run failed: {error}.";
    nothing when the state is `never`.
- Test: `server/test/todo.test.ts`.

- [ ] **Step 1. Write the tests.**
  - With no file, `labeller.state === "never"`.
  - With `{last_run_at:"2026-10-17T01:00:00Z", last_error:null, entries:{}}` the
    state is `ran`.
  - With `"{x"` the state is `unreadable`.
- [ ] **Step 2. Implement, then run.**
  `cd server && npx tsx test/todo.test.ts && npm run typecheck`, then
  `cd ../dashboard && npm run typecheck`. All should PASS.
- [ ] **Step 3. Commit:** "To do says when the mailbox was last labelled".

### Task 7: Record the rule, deploy, catch up, report

- [ ] **Step 1. CLAUDE.md:**
  - add a pipeline table row, "9d. Label the mailbox";
  - add a subsection under "The mailbox reports; it does not decide" stating the
    reversal and its five rules from the spec;
  - add `mail-labels.json` to the list of host-local pipeline artefacts.
- [ ] **Step 2. Run every test suite.** `cd pipeline && npm test`, then
  `cd ../server && npm test`. Both should report all files passed.
- [ ] **Step 3. Dry run on the workstation** against the live mailbox:
  `HIMALAYA_ACCOUNT_DANNY=work npm run mail-label -- --profile danny --since 2026-10-15 --dry-run`.
  Read the decisions.
- [ ] **Step 4. Commit, then deploy.**
  `SEEKER_PI_HOST=pi@seeker-host.local node scripts/deploy-pi.mjs --apply --build`.
  Install the timer with
  `bash deploy/install-timers.sh --apply` or `systemctl --user enable --now seeker-mail-label.timer`.
- [ ] **Step 5. Catch up on the Pi.** First run with `--since 2026-09-01 --dry-run`,
  then for real with `--max-calls 500`. Then check in Gmail through the
  connector that labels and stars landed.
- [ ] **Step 6.** Write the report for Danny.
