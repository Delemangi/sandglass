# Windows only: what `env [NAME=value] program` does elsewhere, for ctrl-click
# on a card of another login folder (launch.js) and for renewing a Claude login
# (providers/claude.js). Herdr can't set a variable itself, and Node can't
# start npm's .cmd files. Exits 9009, as cmd.exe does, when there is no such
# program.
# Usage: with-env.ps1 [NAME=value] <program> [args...]
$ErrorActionPreference = "Stop"

# One argument as Windows programs parse it back, quoted too when cmd.exe
# would act on it (npm's .cmd files run there). Windows PowerShell's own
# call operator drops empty arguments and the quotes inside the others.
function Format-Argument([string]$text) {
    if ($text -ne "" -and $text -notmatch '[\s"&|<>^()]') { return $text }
    $escaped = $text -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1'
    return '"' + $escaped + '"'
}

$words = @($args)
if ([string]$words[0] -match '^[A-Za-z_][A-Za-z0-9_]*=') {
    $name, $value = ([string]$words[0]) -split "=", 2
    [Environment]::SetEnvironmentVariable($name, $value, "Process")
    $words = @($words | Select-Object -Skip 1)
}
# An .exe or .cmd, never a .ps1: that would need the policy removed below.
$found = @(Get-Command ([string]$words[0]) -CommandType Application -ErrorAction SilentlyContinue)
if ($found.Count -eq 0) {
    [Console]::Error.WriteLine("$($words[0]) was not found")
    exit 9009
}
$program = $found[0].Source
$rest = @($words | Select-Object -Skip 1 | ForEach-Object { Format-Argument $_ })

# This script's own `-ExecutionPolicy Bypass`, which every PowerShell the
# program starts would take over.
[Environment]::SetEnvironmentVariable("PSExecutionPolicyPreference", $null, "Process")

$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $program
$start.Arguments = $rest -join " "
$start.UseShellExecute = $false
$start.WorkingDirectory = (Get-Location).ProviderPath
$process = [System.Diagnostics.Process]::Start($start)
$process.WaitForExit()
exit $process.ExitCode
