# Windows only: what `env NAME=value program` does elsewhere, for ctrl-click
# on a card of another login folder (launch.js). Herdr's new tab can't set a
# variable itself.
# Usage: with-env.ps1 NAME=value <program> [args...]
$ErrorActionPreference = "Stop"

$name, $value = ([string]$args[0]) -split "=", 2
$program = [string]$args[1]
$rest = @($args | Select-Object -Skip 2)

[Environment]::SetEnvironmentVariable($name, $value, "Process")
& $program @rest
exit $LASTEXITCODE
