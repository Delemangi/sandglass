# Reads the Antigravity CLI login from Windows Credential Manager and asks the
# Code Assist backend which paid tier it belongs to. Prints only
# { tierId, tierName, credits } (or { error }), credits being the Google AI
# credits' { amount, minimum } or null; the token never leaves this process.
# Usage: antigravity-tier.ps1 [antigravity-cli-version]
param([string]$CliVersion = "1.5.20")
$ErrorActionPreference = "Stop"

$source = @'
using System;
using System.Runtime.InteropServices;

public class HerdrAntigravityCredential
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL
    {
        public int Flags;
        public int Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public int AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredRead(string target, int type, int flags, out IntPtr credential);

    [DllImport("advapi32.dll")]
    public static extern void CredFree(IntPtr credential);
}
'@

function Write-Result($result) {
    $result | ConvertTo-Json -Compress
}

try {
    Add-Type -TypeDefinition $source

    $pointer = [IntPtr]::Zero
    $document = $null
    if ([HerdrAntigravityCredential]::CredRead("gemini:antigravity", 1, 0, [ref]$pointer)) {
        try {
            $credential = [Runtime.InteropServices.Marshal]::PtrToStructure(
                $pointer,
                [type][HerdrAntigravityCredential+CREDENTIAL]
            )
            $bytes = New-Object byte[] $credential.CredentialBlobSize
            [Runtime.InteropServices.Marshal]::Copy(
                $credential.CredentialBlob,
                $bytes,
                0,
                $credential.CredentialBlobSize
            )
            $document = ([Text.Encoding]::UTF8.GetString($bytes)) | ConvertFrom-Json
        }
        finally {
            [HerdrAntigravityCredential]::CredFree($pointer) | Out-Null
        }
    }

    if (-not $document) {
        $fallback = Join-Path $HOME ".gemini/antigravity-cli/antigravity-oauth-token"
        if (Test-Path $fallback) {
            $document = (Get-Content $fallback -Raw) | ConvertFrom-Json
        }
    }

    $token = $document.token.access_token
    if (-not $token) {
        Write-Result @{ error = "no Antigravity login" }
        return
    }

    $project = $env:AGY_AUTH_PROJECT_ID
    if (-not $project) { $project = $env:ANTIGRAVITY_PROJECT_ID }
    if (-not $project) { $project = $env:GEMINI_DEFAULT_PROJECT }
    if (-not $project) {
        $projectFile = Join-Path $HOME ".gemini/antigravity-cli/cache/default_project_id.txt"
        if (Test-Path $projectFile) {
            $project = (Get-Content $projectFile -Raw).Trim()
        }
    }
    if (-not $project) { $project = "default-cli-project" }

    $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
    if (-not $curl) { $curl = Get-Command curl -ErrorAction SilentlyContinue }
    if (-not $curl) {
        Write-Result @{ error = "curl is not available" }
        return
    }

    # The token goes to curl on stdin, without a BOM (see cursor-usage.ps1).
    $noBom = New-Object Text.UTF8Encoding $false
    $OutputEncoding = $noBom
    try { [Console]::InputEncoding = $noBom } catch { }
    $headers = "header = `"Authorization: Bearer $token`"`nheader = `"Content-Type: application/json`"`n"
    $body = @{ cloudaicompanionProject = $project } | ConvertTo-Json -Compress
    $bodyFile = Join-Path $env:TEMP ("herdr-agy-tier-" + [guid]::NewGuid() + ".json")
    try {
        Set-Content -Path $bodyFile -Value $body -Encoding ASCII -NoNewline
        # Without -S: Windows PowerShell stops at anything curl writes to stderr.
        $response = $headers | & $curl.Source -s --max-time 20 --config - `
            -A "antigravity/cli/$CliVersion" --data-binary "@$bodyFile" `
            "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist" 2>$null
    }
    finally {
        Remove-Item $bodyFile -Force -ErrorAction SilentlyContinue
    }
    $response = ($response -join "`n")

    $start = $response.IndexOf("{")
    if ($start -lt 0) {
        Write-Result @{ error = "no reply from Code Assist" }
        return
    }

    $json = $response.Substring($start) | ConvertFrom-Json
    $tier = $json.paidTier
    if (-not $tier) { $tier = $json.currentTier }
    if (-not $tier) {
        Write-Result @{ error = "no tier reported" }
        return
    }

    # The Google AI credits: their amount and the least a request needs.
    # Code Assist leaves the amount out when there are none.
    $credits = $null
    $entry = @($tier.availableCredits) |
        Where-Object { $_ -and ([string]$_.creditType).ToUpper() -eq "GOOGLE_ONE_AI" } |
        Select-Object -First 1
    if ($entry -and $null -ne $entry.creditAmount) {
        $minimum = 0
        if ($null -ne $entry.minimumCreditAmountForUsage) {
            $minimum = [double]$entry.minimumCreditAmountForUsage
        }
        $credits = [ordered]@{ amount = [double]$entry.creditAmount; minimum = $minimum }
    }

    Write-Result ([ordered]@{
        tierId = [string]$tier.id
        tierName = [string]$tier.name
        credits = $credits
    })
}
catch {
    Write-Result @{ error = "tier unavailable" }
}
