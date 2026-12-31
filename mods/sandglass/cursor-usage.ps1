# Reads the Cursor CLI login that the CLI keeps encrypted for this Windows
# user (%APPDATA%\Cursor\auth.dpapi) and asks Cursor for the current usage,
# or with "plan" for the plan's name. Prints only { status, usage },
# { status, plan } or { error }; the access token never leaves this process.
param([ValidateSet("usage", "plan")][string]$Ask = "usage")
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

    # The token goes to curl on stdin, not on its command line. Without a BOM:
    # on a UTF-8 console PowerShell 5.1 would prefix one, and curl rejects it.
    # PowerShell 5.1 takes the BOM from the console's input encoding; with no
    # console to set it on, there is none to add either.
    $noBom = New-Object Text.UTF8Encoding $false
    $OutputEncoding = $noBom
    try { [Console]::InputEncoding = $noBom } catch { }
    $method = if ($Ask -eq "plan") { "GetPlanInfo" } else { "GetCurrentPeriodUsage" }
    $headers ="header = `"Authorization: Bearer $token`"`nheader = `"Content-Type: application/json`"`nheader = `"Accept: application/json`"`n"
    # Without -S: Windows PowerShell stops at anything curl writes to stderr.
    $response = $headers | & $curl.Source -s --max-time 20 --config - `
        -A "herdr-sandglass" --data-binary "{}" -w "`n%{http_code}" `
        "https://api2.cursor.sh/aiserver.v1.DashboardService/$method" 2>$null
    $lines = @($response)
    if ($lines.Count -eq 0) {
        Write-Result @{ error = "no reply from Cursor" }
        return
    }

    $status = [int]$lines[-1]
    $body = $null
    if ($status -ge 200 -and $status -lt 300 -and $lines.Count -gt 1) {
        $body = ($lines[0..($lines.Count - 2)] -join "`n") | ConvertFrom-Json
    }
    if ($Ask -eq "plan") {
        # Only the plan's name; the reply also carries prices and offers.
        $plan = if ($body) { $body.planInfo.planName } else { $null }
        Write-Result ([ordered]@{ status = $status; plan = $plan })
    }
    else {
        Write-Result ([ordered]@{ status = $status; usage = $body })
    }
}
catch {
    Write-Result @{ error = "usage unavailable" }
}
