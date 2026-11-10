# Which profiles the workstation nightly runs. Dot-sourced by run-nightly.ps1.
#
# The same three rules scripts/pi-nightly-all.sh applies on seeker-host, so the two
# hosts agree about who is run:
#
#   - A profile is a directory with a USER.md. A half-made directory has no
#     Source of Truth and every step would produce nothing from it.
#   - Only a profile an account owns is run (config/users.json, read through
#     `npm run profiles:owned`). Removing an account leaves profiles/<slug>/ on
#     disk by design, and until 4 October 2026 this script ran every directory
#     anyway: profiles/testfriend, whose account went on 25 September, was
#     scraped and scored every night here and failed every night, while the Pi
#     had long since stopped. Consent is recorded against an account; no
#     account, no run.
#   - -Profiles narrows the run, it never widens it past ownership. Every
#     profile left out is named with the reason, so the one not being run is
#     the one the log mentions every morning.
#
# Written for Windows PowerShell 5.1, like run-nightly.ps1.

function Select-NightlyProfiles {
    param(
        [Parameter(Mandatory = $true)][string]$ProfilesDir,
        [string[]]$Owned,
        [string[]]$Requested
    )

    $ownedSet = @{}
    foreach ($slug in @($Owned)) {
        if ($slug -ne $null -and $slug.Trim() -ne "") { $ownedSet[$slug.Trim()] = $true }
    }
    $requestedSet = @{}
    foreach ($slug in @($Requested)) {
        if ($slug -ne $null -and $slug.Trim() -ne "") { $requestedSet[$slug.Trim()] = $true }
    }

    $found = @()
    if (Test-Path -LiteralPath $ProfilesDir) {
        $found = @(Get-ChildItem -LiteralPath $ProfilesDir -Directory |
            Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName "USER.md") } |
            Select-Object -ExpandProperty Name |
            Sort-Object)
    }

    $run = @()
    $unowned = @()
    $notRequested = @()
    foreach ($slug in $found) {
        if (-not $ownedSet.ContainsKey($slug)) {
            $unowned += $slug
            continue
        }
        if ($requestedSet.Count -gt 0 -and -not $requestedSet.ContainsKey($slug)) {
            $notRequested += $slug
            continue
        }
        $run += $slug
    }

    # A name asked for that is not a profile at all, so a typo is not a quiet
    # night either.
    $missing = @()
    foreach ($slug in $requestedSet.Keys) {
        if ($found -notcontains $slug) { $missing += $slug }
    }

    return [pscustomobject]@{
        Found        = $found.Count
        Run          = $run
        Unowned      = $unowned
        NotRequested = $notRequested
        Missing      = @($missing | Sort-Object)
    }
}
