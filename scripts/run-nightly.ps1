# Seeker nightly pipeline.
#
# Runs the deterministic steps directly and hands only the scoring pass to Claude.
# Written for Windows PowerShell 5.1: no pipeline chain operators, no ternary.
#
#   .\scripts\run-nightly.ps1                      # every profile an account owns
#   .\scripts\run-nightly.ps1 -Profiles danny      # just one (still only if owned)
#   .\scripts\run-nightly.ps1 -NoModel             # no language model anywhere
#   .\scripts\run-nightly.ps1 -NoPush              # leave the artefacts here
#   .\scripts\run-nightly.ps1 -NoDrift             # skip the seeker-host drift report
#   .\scripts\run-nightly.ps1 -LetterBatch 60      # drain the cover-letter backlog faster
#
# Finishes by pushing this run's artefacts to seeker-host, because the dashboard is
# read there and the pipeline runs here. Operator-owned files are never included.
#
# Register with Task Scheduler (weekdays 08:00):
#   $action  = New-ScheduledTaskAction -Execute "powershell.exe" `
#                -Argument '-NoProfile -ExecutionPolicy Bypass -File "C:\path\to\seeker\scripts\run-nightly.ps1"'
#   (The path has spaces and brackets, so -File's argument must stay quoted.
#   The script finds the repository from its own location, so nothing else in
#   it names a path.)
#   $trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At 8am
#   Register-ScheduledTask -TaskName "Seeker nightly" -Action $action -Trigger $trigger

param(
    [string[]]$Profiles,

    # Skip the model entirely and score with pipeline/src/score.ts. The whole run
    # then needs no network and no model at all. Without this the model is still
    # preferred, and the deterministic scorer is used only if it fails.
    [switch]$NoModel,

    # Do not push this run's artefacts to seeker-host. See the push step at the foot
    # of this script for why the push is on by default.
    [switch]$NoPush,

    # Skip the read-only drift report against seeker-host at the end of the run.
    [switch]$NoDrift,

    # How many cover letters one night writes, highest-scoring roles first.
    #
    # 25 against a dailyCap of 5 is five nights of applications, which is the
    # right shape for a step whose backlog clears over time. Raise it for a
    # deliberate catch-up run and watch the log: the letters are written by one
    # `claude -p`, so a large batch is a long invocation that lands nothing until
    # it finishes. See the step itself for why it is capped at all.
    [int]$LetterBatch = 25
)

$ErrorActionPreference = "Stop"

$Root     = Split-Path -Parent $PSScriptRoot
$Pipeline = Join-Path $Root "pipeline"
$LogDir   = Join-Path $Root "sync\logs"

if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Force -Path $LogDir | Out-Null }
$Log = Join-Path $LogDir ("run-" + (Get-Date -Format "yyyy-MM-dd-HHmm") + ".log")

function Write-Step {
    param([string]$Message)
    $line = "[{0}] {1}" -f (Get-Date -Format "HH:mm:ss"), $Message
    Write-Output $line
    Add-Content -Path $Log -Value $line -Encoding utf8
}

# One line per step into sync/<slug>/run-steps.jsonl, from which the report at
# the end derives every count. See pipeline/src/run-steps.ts. $StepProfile is
# the profile the current step belongs to; Invoke-Step reads it so the call
# sites do not have to pass it through.
$StepProfile = ""
function Record-Step {
    param([string]$Name, [int]$Status, [string]$StepLog, [string]$Expect)
    if ($StepProfile -eq "") { return }
    $recordArgs = @("run", "--silent", "step-record", "--", "--profile", $StepProfile, "--name", $Name, "--status", "$Status", "--started", $RunStarted)
    if ($StepLog -ne "") { $recordArgs += @("--log", $StepLog) }
    if ($Expect -ne "") { $recordArgs += @("--expect", $Expect) }
    $previous = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        Push-Location $Pipeline
        & npm @recordArgs 2>&1 | ForEach-Object { "$_" } | Tee-Object -FilePath $Log -Append
    } finally {
        Pop-Location
        $ErrorActionPreference = $previous
    }
}

function Invoke-Step {
    param([string]$Name, [scriptblock]$Body, [switch]$ContinueOnError)

    Write-Step "START $Name"
    $stepLog = Join-Path $LogDir ("step-" + ($Name -replace "[:/]", "_") + ".log")
    if (Test-Path $stepLog) { Remove-Item $stepLog -Force }
    # A line on stderr is not a failure. The script runs under
    # $ErrorActionPreference = "Stop", and with `2>&1` PowerShell 5.1 turns every
    # stderr line from a native command into a terminating NativeCommandError --
    # so the SEEK scraper's ordinary "no job cards at page 3" warning killed the
    # whole run one minute in, and the log ended without a FAIL line because the
    # exception never reached this function. Only the exit code decides.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $Body 2>&1 | ForEach-Object { "$_" } | Tee-Object -FilePath $Log -Append | Tee-Object -FilePath $stepLog
    } finally {
        $ErrorActionPreference = $previous
    }
    $stepStatus = $LASTEXITCODE
    $expect = ""
    if ($Name -like "score*") { $expect = "jobs" }
    Record-Step -Name $Name -Status $stepStatus -StepLog $stepLog -Expect $expect
    if ($stepStatus -ne 0) {
        Write-Step "FAIL  $Name (exit $stepStatus)"
        if (-not $ContinueOnError) {
            Write-Step "aborting run"
            exit $LASTEXITCODE
        }
        return $false
    }
    Write-Step "OK    $Name"
    return $true
}

# Run a native command whose stderr must not end the script. Same reasoning as
# Invoke-Step; used for the two `claude -p` calls that are not steps.
function Invoke-Native {
    param([scriptblock]$Body)
    $previous = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $Body 2>&1 | ForEach-Object { "$_" } | Tee-Object -FilePath $Log -Append
    } finally {
        $ErrorActionPreference = $previous
    }
}

# Which profiles run: a directory with a USER.md, owned by an account, and in
# -Profiles when that is given. The rules and the reason for each are in
# nightly-profiles.ps1; they are the ones scripts/pi-nightly-all.sh applies on
# seeker-host. This used to be every directory under profiles/, which ran
# profiles/testfriend every night for a week after its account was removed.
. (Join-Path $PSScriptRoot "nightly-profiles.ps1")

# Who owns what, from config/users.json through the pipeline's one reader of
# it. A failure to read it stops the night out loud: "nobody owns anything"
# from a broken install would otherwise look exactly like a quiet night.
$OwnedProfiles = @()
$previousPreference = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    Push-Location $Pipeline
    $OwnedProfiles = @(& npm run --silent profiles:owned 2>$null | ForEach-Object { "$_".Trim() } | Where-Object { $_ -ne "" })
    $ownedStatus = $LASTEXITCODE
} finally {
    Pop-Location
    $ErrorActionPreference = $previousPreference
}
if ($ownedStatus -ne 0) {
    Write-Step "FAILED: could not read who owns which profile (config/users.json). Nothing was run."
    Write-Step "  A profile is only run while an account owns it; see npm run profiles:owned."
    exit 1
}

$Selection = Select-NightlyProfiles -ProfilesDir (Join-Path $Root "profiles") -Owned $OwnedProfiles -Requested $Profiles
if (@($Selection.Unowned).Count -gt 0) {
    Write-Step "$($Selection.Found) profile(s) on disk; NOT running: $(@($Selection.Unowned) -join ', ') (no account owns them)"
}
if (@($Selection.NotRequested).Count -gt 0) {
    Write-Step "$($Selection.Found) profile(s) on disk; NOT running: $(@($Selection.NotRequested) -join ', ') (not in -Profiles)"
}
if (@($Selection.Missing).Count -gt 0) {
    Write-Step "asked for, and not a profile on this disk: $(@($Selection.Missing) -join ', ')"
}
$Profiles = @($Selection.Run)
if ($Profiles.Count -eq 0) {
    Write-Step "FAILED: no profiles to run in $(Join-Path $Root 'profiles')."
    Write-Step "  This is a broken install or a wrong -Profiles, not an empty night."
    exit 1
}

# When this run began, for the report each profile writes at the end.
$RunStarted = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")

Write-Step "Seeker pipeline starting; running $($Profiles.Count) profile(s): $($Profiles -join ', '); log at $Log"

foreach ($ProfileName in $Profiles) {
    Write-Step "===== profile: $ProfileName ====="
    $StepProfile = $ProfileName
    $ProfileStatus = 0
    # The baseline line, so the first step's "produced" is measured against the
    # directory as it was rather than against itself.
    Record-Step -Name "run" -Status 0 -StepLog "" -Expect ""

    Push-Location $Pipeline
    try {
        # 1a-1d. Intake. Every source here is deterministic and reads structured
        #        text rather than a rendered page, so no tokens are spent and a
        #        re-run produces the same artefact. Each step no-ops when it is
        #        disabled in that profile's config.
        Invoke-Step -Name "scrape:seek" -Body {
            npm run --silent scrape -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        Invoke-Step -Name "scrape:jora" -Body {
            npm run --silent jora -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # 1c. Workforce Australia, through its own REST API rather than a browser.
        #     Worth running for a reason the aggregators do not cover: the
        #     application is completed on the platform, so an ad found here can be
        #     submitted end to end.
        Invoke-Step -Name "scrape:workforce" -Body {
            npm run --silent workforce -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # 1d. Employers' own ATS boards. Reaches roles that were never syndicated
        #     to any board, so the applicant pool is whoever thought to look.
        #     No-ops when that profile's employers.json is disabled or empty.
        Invoke-Step -Name "scrape:employers" -Body {
            npm run --silent employers -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # No digest step here, deliberately. `config/users.json` holds the opt-in
        # and the address, it is per-host, and `deploy-pi.mjs` carries it in
        # neither direction — pushing it would delete other people's accounts.
        # So the Pi's accounts are the ones that get mail, and a second sender on
        # a laptop that is usually asleep would either duplicate the Pi's digests
        # or race them for the high-water mark.

        # 1f. Workable's own board, over its JSON endpoint. ats-api tier, no
        #     browser, and off unless search.json enables it.
        Invoke-Step -Name "workable" -Body {
            npm run --silent workable -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # 1g. Venture funds' portfolio boards. The board supplies the link and
        #     the employer's own ATS supplies the ad. Off unless search.json
        #     enables vcBoards.
        Invoke-Step -Name "scrape:vc-boards" -Body {
            npm run --silent vc-boards -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # 1h. UNSW Connect, the university's careers portal. Reads the listings
        #     the server renders into /careers; robots.txt disallows its /api/.
        #     Off unless search.json enables unswConnect.
        Invoke-Step -Name "scrape:unsw-connect" -Body {
            npm run --silent unsw-connect -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # 1i. Employment Hero's job pages, from its sitemap. Ten seconds a page,
        #     capped per night, cached. Off unless search.json enables it.
        Invoke-Step -Name "scrape:employment-hero" -Body {
            npm run --silent employment-hero -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # 1j. The job list on UNSW's employability site: links, each ad read
        #     from the employer's own page. Off unless search.json enables it.
        Invoke-Step -Name "scrape:unsw-employability" -Body {
            npm run --silent unsw-employability -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # 1k. The graduate programmes in profiles/<slug>/programmes.json, each
        #     page read at most once a Sydney day. Writes no ad. A profile with
        #     no programmes.json is a skip.
        Invoke-Step -Name "programme-watch" -Body {
            npm run --silent programme-watch -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # 2. Local Ollama pre-filter. Fails open, so a filter outage never drops ads.
        Invoke-Step -Name "prefilter" -Body {
            npm run --silent prefilter -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # 2b. Mark reposts and cross-board copies so the scoring step tailors each
        #     role once. Deterministic and offline; must run after prefilter, which
        #     writes the queue.json this annotates.
        Invoke-Step -Name "dedupe" -Body {
            npm run --silent dedupe -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # 2d. Record which SEEK ads can be applied to on SEEK at all, so the
        #     autopilot can skip the ones that link out to an employer's own
        #     system before it spends a form read opening one. See pi-daily.sh
        #     for why this has to run every night rather than once.
        Invoke-Step -Name "applyability" -Body {
            npm run --silent applyability -- --profile $ProfileName
        } -ContinueOnError | Out-Null
    }
    finally {
        Pop-Location
    }

    # 3. The one step that needs judgement: score against the Source of Truth and
    #    write the evaluation plus the tailored resume body.
    #
    #    Two implementations. The skill is the better instrument and stays the
    #    default; the deterministic scorer is the floor under it, so a night
    #    where the model is unreachable produces a scored queue rather than
    #    nothing. They are never mixed silently — every evaluation records which
    #    one wrote it in `scored_by`.
    $ScoredByModel = $false

    if (-not $NoModel) {
        Push-Location $Root
        try {
            Write-Step "START score (claude -p) [$ProfileName]"
            # The ids come from the work list, never from queue.json: `pass`
            # lists duplicate copies and closed ads by design, and "every id in
            # queue.json" -- what this prompt said until 4 October 2026 --
            # overrode the skill's own instruction to call work-list.
            $prompt = "Run the seek-intelligence skill for the '$ProfileName' profile: evaluate exactly the ids that ``npm run --silent work-list -- --profile $ProfileName`` prints when run from pipeline/, against profiles/$ProfileName/USER.md, and write sync/$ProfileName/jobs/<id>.json plus sync/$ProfileName/resumes/<id>.txt for each. Do not build the list from queue.json. Follow the CLAUDE.md guardrails exactly."

            Invoke-Native { claude -p $prompt --permission-mode acceptEdits }
            $claudeStatus = $LASTEXITCODE
            # Recorded with --expect jobs: a model session that exits 0 having
            # landed nothing (every write held for approval, 23 September 2026)
            # is a FAIL line, not an OK one.
            Record-Step -Name "score" -Status $claudeStatus -StepLog "" -Expect "jobs"
            if ($claudeStatus -ne 0) {
                Write-Step "FAIL  score [$ProfileName] (exit $claudeStatus) - falling back to the deterministic scorer"
            }
            else {
                Write-Step "OK    score [$ProfileName]"
                $ScoredByModel = $true
            }
        }
        finally {
            Pop-Location
        }
    }

    if (-not $ScoredByModel) {
        Push-Location $Pipeline
        try {
            Invoke-Step -Name "score:deterministic" -Body {
                npm run --silent score -- --profile $ProfileName
            } -ContinueOnError | Out-Null
        }
        finally {
            Pop-Location
        }
    }

    # 3b. Write the cover letters.
    #
    #     This step did not exist until 9 August 2026, and its absence was the
    #     reason the unattended path applied to everything without a letter. The
    #     scoring prompt above asks for evaluations and resume bodies only;
    #     `render-cover-letters` below then compiled a directory nothing wrote
    #     to, and did so silently, because a profile with no generated letters is
    #     a legitimate state. The 70 letters on disk were all made by hand in an
    #     interactive session. Every autopilot application therefore reached
    #     SEEK's cover-letter question with nothing to type, and the driver did
    #     the honest thing with that: it explicitly selected "Don't include a
    #     cover letter".
    #
    #     A second `claude -p` rather than a clause added to the scoring prompt.
    #     Scoring writes the evaluations everything else is keyed on and letters
    #     are downstream of them, so a night where the letters fail should still
    #     leave a scored queue, a rendered resume and a working dashboard. One
    #     invocation doing both cannot report that split, and `$LASTEXITCODE`
    #     would attribute the failure to whichever half ran last.
    #
    #     Gated on the model for the reason the scoring step is: there is no
    #     deterministic fallback here and there should not be. The deterministic
    #     scorer's talking points are resume-bullet fragments in the third person
    #     — "Personal Project - Minishift, workforce management SaaS (January
    #     2026 - present) - took a university group project on solo" — and a
    #     letter assembled from those reads worse than no letter at all. Turning
    #     them into prose means composing sentences about somebody's experience,
    #     which is the one thing the deterministic paths are built to be
    #     incapable of. So without a model there is no letter, the autopilot
    #     records `skipped_no_letter`, and the role waits.
    #
    #     Capped, ordered by score, for the reason `apply-plans` below is capped:
    #     the backlog is not a night's work. One August night a profile had 483 roles
    #     above the autopilot's own floor of 70 with no letter, and the letter
    #     threshold is lower still at 60. One `claude -p` asked for all of them
    #     exhausts its context or runs for hours, and `write-cover-letters`
    #     refuses a batch whole — so a single model tell in the six hundredth
    #     letter loses the other five hundred and ninety-nine.
    #
    #     Ordering by fitness_score is what makes a cap converge rather than
    #     merely truncate: against a dailyCap of 5, a batch of $LetterBatch is
    #     several nights of applications, and it is drawn from the roles most
    #     likely to be applied to rather than from whichever ones readdir
    #     returned first. The backlog clears over successive nights, highest
    #     score first, which is the order it should clear in anyway.
    if (-not $NoModel) {
        Push-Location $Root
        try {
            Write-Step "START cover-letters (claude -p, top $LetterBatch) [$ProfileName]"
            $letterPrompt = "Run step 5b of the seek-intelligence skill for the '$ProfileName' profile. Find every role in sync/$ProfileName/jobs/ that clears coverLetterThreshold and has no file in sync/$ProfileName/cover-letters/ yet, order them by fitness_score descending, take the highest $LetterBatch, and write a tailored cover letter for each. Choose a shape from pipeline/src/letter-shapes.ts for each role and record it on the letter. Land them in one batch with write-cover-letters. Never rewrite a letter that already exists. Follow the CLAUDE.md guardrails exactly, and the house style in step 5b -- write-cover-letters rejects the whole batch over a single model tell, over a missing shape, and over a paragraph count that does not match the shape, so check all three before landing."

            Invoke-Native { claude -p $letterPrompt --permission-mode acceptEdits }
            if ($LASTEXITCODE -ne 0) {
                Write-Step "FAIL  cover-letters [$ProfileName] (exit $LASTEXITCODE) - roles above the threshold will be held back by the autopilot until a letter exists"
            }
            else {
                Write-Step "OK    cover-letters [$ProfileName]"
            }
        }
        finally {
            Pop-Location
        }
    }
    else {
        Write-Step "SKIP  cover-letters [$ProfileName] (-NoModel; there is no deterministic letter and deliberately so)"
    }

    Push-Location $Pipeline
    try {
        # 4a. Lay out each resume body as an ATS-safe PDF.
        Invoke-Step -Name "render" -Body {
            npm run --silent render -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # 4b. Compile any generated cover letters. ContinueOnError because pdflatex
        #     is an optional dependency: a machine without a TeX distribution should
        #     still complete the run rather than fail the whole night over letters.
        Invoke-Step -Name "render-cover-letters" -Body {
            npm run --silent render-cover-letters -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # 5. Enforce the guardrails mechanically. Non-zero exit means non-compliant
        #    output reached this profile's jobs dir, which is a hard failure.
        # 5b. Structural check of the handoff directory: orphaned resumes, stranded
        #     overrides, a role scored twice. Advisory — it never blocks a run.
        Invoke-Step -Name "audit" -Body {
            npm run --silent audit -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # 7. Build a fill plan for any role whose employer publishes its
        #    application form. Costs one HTTP request per Greenhouse role and
        #    nothing at all for the rest — locating the form is a URL check, so a
        #    queue with no Greenhouse ads makes no requests. Never submits.
        #
        #    Capped, and the cap is the point. A SEEK plan is not an HTTP request:
        #    it walks the whole apply wizard in a signed-in browser. Uncapped over
        #    685 roles at 60+ that is a slow, repetitive, and highly visible
        #    footprint on one site, inside a step marked ContinueOnError where a
        #    rate-limit would be logged as OK. `aboveThreshold` now orders by
        #    score, so the cap takes the roles most likely to be applied to rather
        #    than whichever ones the directory listing returned first.
        Invoke-Step -Name "apply-plans" -Body {
            npm run --silent apply -- --profile $ProfileName --all --limit 40
        } -ContinueOnError | Out-Null

        # 8. Read the mailbox and record what it says about applications already
        #    sent. Writes sync/<slug>/email-signals.json and NOTHING else — in
        #    particular it does not touch status-overrides.json, which is the
        #    operator's own record. Each signal carries the sentence it rests on
        #    and a proposed status, and the Auto-applied tab is where a person
        #    confirms one. See pipeline/src/email-signals.ts.
        #
        #    It lives here rather than in pi-daily.sh because it cannot run
        #    there: the mail is read through the Himalaya CLI, which is installed
        #    on this workstation under ~/.local/bin and is not in the pipeline
        #    container image. Putting it in the Pi script would have produced a
        #    step that failed silently every night, which is the exact failure
        #    shape the rest of this pipeline is written to avoid.
        #
        #    ContinueOnError: an unreachable mailbox or a rate-limited API is a
        #    delivery that has not happened yet, not a run that failed. The
        #    signals file on disk stays as it was and the next run refreshes it.
        Invoke-Step -Name "email-scan" -Body {
            npm run --silent email-scan -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        # Lessons from what employers did with past applications, for the
        # scorer (outcome-lessons.ts). Without them it scores as before. On a
        # profile whose mailbox nothing on this machine reads, the step skips
        # itself and says so: lessons built with no replies say "avoid" about
        # everything (2 October 2026).
        Invoke-Step -Name "outcome-lessons" -Body {
            npm run --silent outcome-lessons -- --profile $ProfileName
        } -ContinueOnError | Out-Null

        $ok = Invoke-Step -Name "validate" -Body {
            npm run --silent validate -- --profile $ProfileName
        } -ContinueOnError
        if (-not $ok) {
            Write-Step "GUARDRAIL VIOLATION [$ProfileName] - review the errors above before applying to anything"
            $ProfileStatus = 1
        }

        # Say that this run happened, for this profile, on this host.
        #
        # Both hosts write into the same sync/run-status.json keyed by host and
        # profile, so neither overwrites the other and `npm run report -- --check`
        # can name the one that has gone quiet. Without it, a host that has
        # silently stopped is indistinguishable from a quiet job market: no new
        # matches, no new signals, nothing sent, all of them ordinary outcomes.
        #
        # ContinueOnError: the report records something that already happened,
        # and failing the run over it would be the tail wagging the dog.
        # The real status: 1 when validate failed. It said 0 whatever happened.
        $StepProfile = ""
        Invoke-Step -Name "report" -Body {
            npm run --silent report -- --profile $ProfileName --started $RunStarted --status $ProfileStatus
        } -ContinueOnError | Out-Null
    }
    finally {
        Pop-Location
    }
}

# 7. Hand this run's artefacts to seeker-host.
#
# The pipeline runs here because scraping needs Playwright and cover letters need
# pdflatex, neither of which is in the Pi's image; the dashboard is read there,
# because that is where the operator's record lives. So every ad, evaluation,
# resume and letter this run produced is born on the wrong machine, and a board
# served from the Pi shows last night's roles until they are moved across.
#
# Artefacts only. sync-pi.mjs holds back the six operator-owned files unless
# --force, which is not passed here and must never be: this box has no claim on a
# status the operator set in the dashboard. The same refusal means no container
# restart is needed, since only an operator-owned file is cached in a way that
# survives a write.
#
# ContinueOnError, and last: a Pi that is asleep or off the LAN is a delivery
# that has not happened yet, not a run that failed. The artefacts are on disk
# either way and `node scripts/sync-pi.mjs push --apply` moves them later.
if (-not $NoPush) {
    Push-Location $Root
    try {
        Invoke-Step -Name "push:seeker-host" -Body {
            node scripts/sync-pi.mjs push --apply
        } -ContinueOnError | Out-Null
    }
    finally {
        Pop-Location
    }
}
else {
    Write-Step "SKIP  push:seeker-host (-NoPush)"
}

# Do the two hosts still agree? Profiles, the per-profile apply limits and the
# submission ledger are the three things no deploy and no sync carries, and on
# 25 September 2026 profiles/danny on the Pi was five weeks behind this box
# with nothing to say so. This asks the Pi for a manifest and compares. It
# reports and changes nothing: exit 1 is drift to look at, exit 3 is a Pi that
# could not be asked, and neither is "the hosts agree". ContinueOnError and
# last, like the push: a Pi that is off is not a run that failed.
if (-not $NoDrift) {
    Push-Location $Root
    try {
        Invoke-Step -Name "drift:seeker-host" -Body {
            node scripts/drift-pi.mjs
        } -ContinueOnError | Out-Null
    }
    finally {
        Pop-Location
    }
}
else {
    Write-Step "SKIP  drift:seeker-host (-NoDrift)"
}

Write-Step "Seeker pipeline complete"
