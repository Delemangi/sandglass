# Windows only: what `env NAME=value program` does elsewhere, for ctrl-click
# on a card of another login folder (launch.js). Herdr's new tab can't set a
# variable itself.
# Usage: with-env.ps1 NAME=value <program> [args...]
$ErrorActionPreference = "Stop"

# One argument as Windows programs parse it back, quoted too when cmd.exe
# would act on it (npm's .cmd files run there). Windows PowerShell's own
# call operator drops empty arguments and the quotes inside the others.
function Format-Argument([string]$text) {
    if ($text -ne "" -and $text -notmatch '[\s"&|<>^()]') { return $text }
    $escaped = $text -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1'
    return '"' + $escaped + '"'
}

$name, $value = ([string]$args[0]) -split "=", 2
# An .exe or .cmd, never a .ps1: that would need the policy removed below.
$program = @(Get-Command ([string]$args[1]) -CommandType Application)[0].Source
$rest = @($args | Select-Object -Skip 2 | ForEach-Object { Format-Argument $_ })

[Environment]::SetEnvironmentVariable($name, $value, "Process")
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
