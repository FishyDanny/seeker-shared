# Read the mailbox once a day and record what employers have said.
#
#   .\scripts\email-scan-daily.ps1                  # every profile an account owns
#   .\scripts\email-scan-daily.ps1 -Profiles danny  # just one (still only if owned)
#
# Writes sync/<slug>/email-signals.json and nothing else. In particular it does
# not touch status-overrides.json: a signal proposes a status and the operator
# confirms it in the dashboard's Auto-applied tab. See docs/email-signals.md.
#
# ## Why this is a separate task from the nightly
#
# `run-nightly.ps1` runs this step too, and where both are registered the scan
# simply runs twice — it is idempotent and rewrites the same file from the same
# mailbox, so that is wasteful rather than wrong.
#
# They are separate because they are different commitments. The nightly scrapes
# four boards, spends model calls scoring and writing letters, and pushes to the
# Pi; this reads a mailbox. Somebody who wants their application statuses kept
# current should not have to opt into the whole pipeline to get it, and somebody
# who has not yet decided to run the pipeline unattended should still be told
# when an employer replies.
#
# Register it (daily, 07:30):
#   $action  = New-ScheduledTaskAction -Execute "powershell.exe" `
#                -Argument '-NoProfile -ExecutionPolicy Bypass -File "C:\path\to\seeker\scripts\email-scan-daily.ps1"'
#   (The path has spaces and brackets, so -File's argument must stay quoted.)
#   $trigger = New-ScheduledTaskTrigger -Daily -At 7:30am
#   Register-ScheduledTask -TaskName "Seeker email scan" -Action $action -Trigger $trigger
#
# ## It cannot run on the Pi
#
# Mail is read through the Himalaya CLI, which lives under ~/.local/bin on this
# workstation and is not in the pipeline container image. A copy of this in
# pi-daily.sh would fail every night and report nothing, which is the silent
# failure the rest of this pipeline is written to avoid.

param(
    [string[]]$Profiles
)

$ErrorActionPreference = "Continue"

$Root     = Split-Path -Parent $PSScriptRoot
$Pipeline = Join-Path $Root "pipeline"
$LogDir   = Join-Path $Root "sync\logs"

if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Force -Path $LogDir | Out-Null }
$Log = Join-Path $LogDir ("email-scan-" + (Get-Date -Format "yyyy-MM-dd") + ".log")

function Write-Step {
    param([string]$Message)
    $line = "[{0}] {1}" -f (Get-Date -Format "HH:mm:ss"), $Message
    Write-Output $line
    Add-Content -Path $Log -Value $line -Encoding utf8
}

# The nightly's rules (nightly-profiles.ps1): a USER.md, an owning account, and
# -Profiles only narrowing. Every directory under profiles/ used to be read,
# including profiles/testfriend after its account was removed.
. (Join-Path $PSScriptRoot "nightly-profiles.ps1")

Push-Location $Pipeline
try {
    $OwnedProfiles = @(& npm run --silent profiles:owned 2>$null | ForEach-Object { "$_".Trim() } | Where-Object { $_ -ne "" })
    $ownedStatus = $LASTEXITCODE
}
finally {
    Pop-Location
}
if ($ownedStatus -ne 0) {
    Write-Step "FAILED: could not read who owns which profile (config/users.json). No mailbox was read."
    exit 1
}
$Selection = Select-NightlyProfiles -ProfilesDir (Join-Path $Root "profiles") -Owned $OwnedProfiles -Requested $Profiles
if (@($Selection.Unowned).Count -gt 0) {
    Write-Step "NOT scanning: $(@($Selection.Unowned) -join ', ') (no account owns them)"
}
if (@($Selection.Missing).Count -gt 0) {
    Write-Step "asked for, and not a profile on this disk: $(@($Selection.Missing) -join ', ')"
}
$Profiles = @($Selection.Run)
if ($Profiles.Count -eq 0) {
    Write-Step "FAILED: no profiles to scan. This is a broken install or a wrong -Profiles."
    exit 1
}

Write-Step "email scan starting; profiles: $($Profiles -join ', ')"

Push-Location $Pipeline
try {
    foreach ($ProfileName in $Profiles) {
        Write-Step "START $ProfileName"
        # A profile with no submission ledger exits zero having done nothing,
        # which is the correct outcome for one that has never applied to
        # anything rather than an error worth reporting every morning.
        # Collected and written explicitly rather than piped through Tee-Object.
        # Tee-Object has no -Encoding on Windows PowerShell 5.1 and writes
        # UTF-16, so its output landed in this UTF-8 log as bytes with a space
        # between every character. Every line was there and none of it was
        # readable, which is a bad property for the file somebody opens when the
        # scan did something unexpected.
        $out = npm run --silent email-scan -- --profile $ProfileName 2>&1 | Out-String
        Write-Output $out
        Add-Content -Path $Log -Value $out -Encoding utf8
        if ($LASTEXITCODE -ne 0) {
            Write-Step "FAIL  $ProfileName (exit $LASTEXITCODE) - signals already on disk are unchanged"
        }
        else {
            Write-Step "OK    $ProfileName"
        }
    }
}
finally {
    Pop-Location
}

Write-Step "email scan complete"
