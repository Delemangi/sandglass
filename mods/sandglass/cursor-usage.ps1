# Reads the Cursor CLI login that the CLI keeps encrypted for this Windows
# user (%APPDATA%\Cursor\auth.dpapi) and asks Cursor for the current usage.
# Prints only { status, usage } (or { error }); the access token never leaves
# this process.
$ErrorActionPreference = "Stop"

function Write-Result($result) {
    $result | ConvertTo-Json -Compress -Depth 10
}

try {
    $file = Join-Path $env:APPDATA "Cursor\auth.dpapi"
    if (-not (Test-Path $file)) {
        Write-Result @{ error = "no Cursor login" }
        return
    }

    Add-Type -AssemblyName System.Security
    $sealed = (Get-Content $file -Raw | ConvertFrom-Json).dpapi
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect(
        [Convert]::FromBase64String($sealed),
        $null,
        [Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    $token = ([Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json).accessToken
    if (-not $token) {
        Write-Result @{ error = "no Cursor login" }
        return
    }

    $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
    if (-not $curl) {
        Write-Result @{ error = "curl is not available" }
        return
    }

    # The token goes to curl on stdin, not on its command line.
    $headers = "header = `"Authorization: Bearer $token`"`nheader = `"Content-Type: application/json`"`nheader = `"Accept: application/json`"`n"
    $response = $headers | & $curl.Source -sS --max-time 20 --config - `
        -A "herdr-sandglass" --data-binary "{}" -w "`n%{http_code}" `
        "https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage" 2>$null
    $lines = @($response)
    if ($lines.Count -eq 0) {
        Write-Result @{ error = "no reply from Cursor" }
        return
    }

    $status = [int]$lines[-1]
    $usage = $null
    if ($status -ge 200 -and $status -lt 300 -and $lines.Count -gt 1) {
        $usage = ($lines[0..($lines.Count - 2)] -join "`n") | ConvertFrom-Json
    }
    Write-Result ([ordered]@{ status = $status; usage = $usage })
}
catch {
    Write-Result @{ error = "usage unavailable" }
}
